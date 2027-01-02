//! Compare an offline workspace with its independent restored copy.
use std::{
    fs::{self, File},
    io::{self, Read},
    path::{Component, Path, PathBuf},
};

use rustix::{
    fd::OwnedFd,
    fs::{AtFlags, CWD, Dir, FileType, Mode, OFlags, Stat, fstat, open, openat, statat},
};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

const MISMATCH: &str = "Cannot confirm independent, matching prior workspace or file copies.";

pub(super) fn compare(source: &Path, restored: &Path) -> Result<Value, String> {
    compare_trees(source, restored).map_err(|_| MISMATCH.to_owned())
}

fn invalid() -> io::Error {
    io::ErrorKind::InvalidData.into()
}

fn compare_trees(source: &Path, restored: &Path) -> io::Result<Value> {
    let (left, a, a_stat) = directory_root(source)?;
    let (right, b, b_stat) = directory_root(restored)?;
    if left.starts_with(&right) || right.starts_with(&left) {
        return Err(invalid());
    }
    let mut relative = Vec::new();
    let mut inventory = Sha256::new();
    let matched = compare_entries(&a, &b, &a_stat, &b_stat, &mut relative, &mut inventory)?;
    if matched == 0
        || !unchanged(&a_stat, &statat(CWD, left, AtFlags::SYMLINK_NOFOLLOW)?)
        || !unchanged(&b_stat, &statat(CWD, right, AtFlags::SYMLINK_NOFOLLOW)?)
    {
        return Err(invalid());
    }
    Ok(json!({"matchedFiles":matched,"sha256":format!("{:x}", inventory.finalize())}))
}

fn directory_root(path: &Path) -> io::Result<(PathBuf, OwnedFd, Stat)> {
    // Match Node's path.resolve before checking the final component for links.
    let mut resolved = PathBuf::new();
    for component in std::path::absolute(path)?.components() {
        match component {
            Component::ParentDir => {
                resolved.pop();
            }
            Component::CurDir => {}
            other => resolved.push(other.as_os_str()),
        }
    }
    let before = statat(CWD, &resolved, AtFlags::SYMLINK_NOFOLLOW)?;
    if FileType::from_raw_mode(before.st_mode) != FileType::Directory {
        return Err(invalid());
    }
    let path = fs::canonicalize(resolved)?;
    let handle = open(&path, open_flags(&before)?, Mode::empty())?;
    if !unchanged(&before, &fstat(&handle)?) {
        return Err(invalid());
    }
    Ok((path, handle, before))
}

fn open_flags(info: &Stat) -> io::Result<OFlags> {
    let common = OFlags::RDONLY | OFlags::NOFOLLOW | OFlags::CLOEXEC;
    match FileType::from_raw_mode(info.st_mode) {
        FileType::Directory => Ok(common | OFlags::DIRECTORY),
        FileType::RegularFile if info.st_nlink == 1 => Ok(common | OFlags::NONBLOCK),
        _ => Err(invalid()),
    }
}

fn same_inode(a: &Stat, b: &Stat) -> bool {
    a.st_dev == b.st_dev && a.st_ino == b.st_ino
}

fn unchanged(before: &Stat, after: &Stat) -> bool {
    same_inode(before, after)
        && before.st_mode == after.st_mode
        && before.st_nlink == after.st_nlink
        && before.st_size == after.st_size
        && before.st_mtime == after.st_mtime
        && before.st_mtime_nsec == after.st_mtime_nsec
        && before.st_ctime == after.st_ctime
        && before.st_ctime_nsec == after.st_ctime_nsec
}

fn names(handle: &OwnedFd) -> io::Result<Vec<String>> {
    let mut names = Vec::new();
    for item in Dir::read_from(handle)? {
        let item = item?;
        let name = item.file_name().to_str().map_err(|_| invalid())?;
        if !matches!(name, "." | "..") {
            names.push(name.to_owned());
        }
    }
    // JavaScript sorts strings by UTF-16 code units, including astral filenames.
    names.sort_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
    Ok(names)
}

fn compare_entries(
    a: &OwnedFd,
    b: &OwnedFd,
    a_stat: &Stat,
    b_stat: &Stat,
    relative: &mut Vec<String>,
    inventory: &mut Sha256,
) -> io::Result<u64> {
    if same_inode(a_stat, b_stat)
        || !unchanged(a_stat, &fstat(a)?)
        || !unchanged(b_stat, &fstat(b)?)
    {
        return Err(invalid());
    }
    let files = match (
        FileType::from_raw_mode(a_stat.st_mode),
        FileType::from_raw_mode(b_stat.st_mode),
    ) {
        (FileType::Directory, FileType::Directory) => {
            let entries = names(a)?;
            if entries != names(b)? {
                return Err(invalid());
            }
            inventory.update(serde_json::to_vec(&("directory", &*relative))?);
            inventory.update(b"\n");
            let mut files = 0_u64;
            for name in entries {
                let left = statat(a, name.as_str(), AtFlags::SYMLINK_NOFOLLOW)?;
                let right = statat(b, name.as_str(), AtFlags::SYMLINK_NOFOLLOW)?;
                let source = openat(a, name.as_str(), open_flags(&left)?, Mode::empty())?;
                let copy = openat(b, name.as_str(), open_flags(&right)?, Mode::empty())?;
                relative.push(name);
                let count = compare_entries(&source, &copy, &left, &right, relative, inventory)?;
                relative.pop();
                files = files.checked_add(count).ok_or_else(invalid)?;
            }
            files
        }
        (FileType::RegularFile, FileType::RegularFile)
            if a_stat.st_nlink == 1 && b_stat.st_nlink == 1 && a_stat.st_size == b_stat.st_size =>
        {
            let size = u64::try_from(a_stat.st_size).map_err(|_| invalid())?;
            let digest = file_hash(File::from(a.try_clone()?), size)?;
            if digest != file_hash(File::from(b.try_clone()?), size)? {
                return Err(invalid());
            }
            inventory.update(serde_json::to_vec(&("file", &*relative, size, digest))?);
            inventory.update(b"\n");
            1
        }
        _ => return Err(invalid()),
    };
    if !unchanged(a_stat, &fstat(a)?) || !unchanged(b_stat, &fstat(b)?) {
        return Err(invalid());
    }
    Ok(files)
}

fn file_hash(mut file: File, size: u64) -> io::Result<String> {
    let mut hash = Sha256::new();
    let mut buffer = [0; 64 * 1024];
    let mut remaining = size;
    loop {
        let count = file.read(&mut buffer)?;
        if count == 0 {
            break;
        }
        remaining = remaining.checked_sub(count as u64).ok_or_else(invalid)?;
        hash.update(&buffer[..count]);
    }
    if remaining != 0 {
        return Err(invalid());
    }
    Ok(format!("{:x}", hash.finalize()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::{FileTypeExt, symlink};

    #[test]
    fn matches_reference_inventory_hash_without_disclosing_paths() {
        let directory = tempfile::tempdir().unwrap();
        let source = directory.path().join("private-source");
        let restored = directory.path().join("private-source-copy");
        for root in [&source, &restored] {
            fs::create_dir_all(root.join("archive")).unwrap();
            fs::create_dir(root.join("empty")).unwrap();
            fs::write(root.join("archive").join("quote\"\nattachment"), "original").unwrap();
            fs::write(root.join("board.sqlite-wal"), [0_u8, 255, 128]).unwrap();
            fs::write(root.join("𐀀"), "").unwrap();
            fs::write(root.join("\u{e000}"), "higher").unwrap();
        }
        // This digest was captured with compareOfflineTrees, including UTF-16 sort order.
        assert_eq!(
            compare(&source, &restored).unwrap(),
            json!({
                "matchedFiles":4,
                "sha256":"f7493c61a6c0bb80fc511e99d9732818ba9eea1fb29a492abd7471ea806b2f8c"
            })
        );
        let lexical = source.join("unused").join("..");
        assert_eq!(compare(&lexical, &restored), compare(&source, &restored));
    }

    #[test]
    fn rejects_nonindependent_empty_and_mismatched_trees() {
        let directory = tempfile::tempdir().unwrap();
        let source = directory.path().join("private-source");
        let restored = directory.path().join("private-copy");
        fs::create_dir_all(source.join("nested")).unwrap();
        fs::create_dir_all(restored.join("nested")).unwrap();
        let reject = |a: &Path, b: &Path| assert_eq!(compare(a, b), Err(MISMATCH.to_owned()));
        reject(&source, &restored);
        reject(&source, &source);
        reject(&source, &source.join("nested"));
        let filename = "confidential-attachment";
        let original = source.join(filename);
        let copy = restored.join(filename);
        fs::write(&original, "original").unwrap();
        reject(&source, &restored);
        fs::write(&copy, "modified").unwrap();
        reject(&source, &restored);
        fs::remove_file(&copy).unwrap();
        fs::hard_link(&original, &copy).unwrap();
        reject(&source, &restored);
        fs::remove_file(&copy).unwrap();
        fs::write(&copy, "original").unwrap();
        let elsewhere = directory.path().join("outside-hardlink");
        fs::hard_link(&copy, &elsewhere).unwrap();
        reject(&source, &restored);
        fs::remove_file(elsewhere).unwrap();
        fs::remove_file(&copy).unwrap();
        symlink(&original, &copy).unwrap();
        reject(&source, &restored);
        let alias = directory.path().join("alias");
        symlink(&source, &alias).unwrap();
        reject(&alias, &restored);
        fs::remove_file(&copy).unwrap();
        let socket = std::os::unix::net::UnixListener::bind(&copy).unwrap();
        assert!(fs::symlink_metadata(&copy).unwrap().file_type().is_socket());
        reject(&source, &restored);
        drop(socket);
    }
}
