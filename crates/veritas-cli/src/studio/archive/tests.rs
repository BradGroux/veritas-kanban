use super::*;
use std::{
    cell::Cell,
    fs,
    os::unix::fs::{MetadataExt, symlink},
};

fn take() -> Value {
    let chapters = json!([
        {"time":0,"caption":"A < B","expected":"The result"},
        {"time":0.12,"caption":"Read & review","expected":"The second result"},
    ]);
    let track = captions(&chapters, 0.8).unwrap();
    let steps_text = walkthrough(&chapters).unwrap();
    json!({
        "plan":{"version":1,"goal":"Review the <board>","audience":"New operators",
            "environment":"Board","start":"main","fixture":"Demo","width":1280,"height":800,
            "steps":[
                {"control":"Open tasks","expected":"Task added","caption":"Click the task"},
                {"control":"Open guide","expected":"Guide shown","input":"fictional","pause":2},
            ],
        },
        "duration":0.8,"chapters":chapters,"name":"demo-fixture","captions":track,"walkthrough":steps_text,
        "viewport":"1280 × 800 × light","revision":"d".repeat(64),
        "video":"must not be in receipt","stills":["must not be in receipt"],
    })
}

fn selection() -> Value {
    json!([
        {"index":1,"title":"  Read the guide ","action":" Read it ","outcome":"See the guide",
         "note":"Keep the edit. <script>alert(0)</script>","alt":"Quoted \"guide\""},
        {"index":0,"title":"First","action":"Opened tasks","outcome":"Tasks shown","note":"","alt":"  "},
    ])
}

#[test]
fn save_exports_edited_guide_and_keeps_original_recording() {
    let root = tempfile::tempdir().unwrap();
    let take = take();
    let recording = b"fictional encoded movie";
    let saved = save(
        &take,
        root.path(),
        &selection(),
        recording,
        &[b"first image".as_slice(), b"second image"],
    )
    .unwrap();
    let file = |name| fs::read(saved.join(name)).unwrap();
    let read = |name| serde_json::from_slice::<Value>(&file(name)).unwrap();
    assert_eq!(file("demo.mp4"), recording);
    assert_eq!(file("step-2.jpg"), b"second image");
    assert!(!saved.join("step-1.jpg").exists());
    assert_eq!(read("plan.json"), take["plan"]);
    assert_eq!(read("guide-plan.json")["steps"][0]["control"], "Open guide");
    assert_eq!(read("guide-plan.json")["steps"][0]["caption"], "Read it");
    assert_eq!(
        read("guide-plan.json")["steps"][0]["expected"],
        "See the guide"
    );
    assert_eq!(read("guide-plan.json")["steps"][0]["input"], "fictional");
    assert_eq!(read("guide.json")["video"], files::digest(recording));
    assert_eq!(read("guide.json")["steps"][0]["time"], 0.12);
    let receipt = read("receipt.json");
    for key in ["video", "stills", "captions", "walkthrough"] {
        assert!(receipt.get(key).is_none());
    }
    assert_eq!(receipt["guideSelection"][0]["title"], "Read the guide");
    let html = String::from_utf8(file("guide.html")).unwrap();
    assert!(html.contains("Review the &lt;board&gt;"));
    assert!(html.contains("App fingerprint dddddddddddd"));
    assert!(html.contains("&lt;script&gt;alert(0)&lt;/script&gt;"));
    assert!(html.contains("alt=\"Quoted &quot;guide&quot;\""));
    assert!(html.contains("demo.mp4#t=0.120"));
    assert!(html.contains("src=\"data:text/vtt;charset=utf-8;base64,"));
    assert_eq!(
        file("captions.vtt"),
        take["captions"].as_str().unwrap().as_bytes()
    );
    assert_eq!(fs::metadata(&saved).unwrap().mode() & 0o777, 0o700);
    assert_eq!(
        fs::metadata(saved.join("receipt.json")).unwrap().mode() & 0o777,
        0o600
    );
    assert_eq!(fs::read_dir(root.path()).unwrap().count(), 1);
}

#[test]
fn invalid_save_leaves_no_stage_and_publication_cannot_replace_a_directory() {
    let root = tempfile::tempdir().unwrap();
    let mut selection = selection();
    selection[0]["index"] = 0.into();
    assert!(save(&take(), root.path(), &selection, b"movie", &[b"still"]).is_err());
    let mut bad = take();
    bad["name"] = "../escape".into();
    assert!(save(&bad, root.path(), &self::selection(), b"movie", &[b"still"]).is_err());
    let mut secret = self::selection();
    secret[0]["action"] = "Reset the API-key".into();
    assert!(
        save(
            &take(),
            root.path(),
            &secret,
            b"movie",
            &[b"still", b"still"]
        )
        .is_err()
    );
    assert_eq!(fs::read_dir(root.path()).unwrap().count(), 0);

    let stage = files::staging(root.path(), ".veritas-saving-").unwrap();
    let suffix = stage
        .path()
        .file_name()
        .unwrap()
        .to_str()
        .unwrap()
        .rsplit('-')
        .next()
        .unwrap();
    let existing = root.path().join(format!("demo-fixture-{suffix}"));
    fs::create_dir(&existing).unwrap();
    let inode = fs::metadata(&existing).unwrap().ino();
    assert_eq!(
        files::publish(stage, root.path(), "demo-fixture")
            .unwrap_err()
            .kind(),
        std::io::ErrorKind::AlreadyExists
    );
    assert_eq!(fs::metadata(existing).unwrap().ino(), inode);
    assert_eq!(fs::read_dir(root.path()).unwrap().count(), 1);
}

#[test]
fn caption_boundaries_are_one_tick_apart_and_end_at_video_duration() {
    let chapters =
        json!([{"time":0,"caption":"A < B","expected":"Verified"},{"time":0.12,"caption":"A & B"}]);
    assert_eq!(
        captions(&chapters, 0.8).unwrap(),
        "WEBVTT\n\n00:00:00.000 --> 00:00:00.119\nA &lt; B\n\n00:00:00.120 --> 00:00:00.800\nA &amp; B\n"
    );
    assert_eq!(
        walkthrough(&chapters).unwrap(),
        "1. 00:00:00.000 A < B\n   Look for “Verified”.\n\n2. 00:00:00.120 A & B"
    );
    assert!(captions(&chapters, 0.11).is_err());
}

#[test]
fn dropped_draft_recovers_only_verified_frames() {
    let root = tempfile::tempdir().unwrap();
    let shelf_root = root.path().join("shelf");
    let shelf = RecoveryShelf::new(&shelf_root, root.path());
    assert_eq!(shelf.list().unwrap(), json!([]));
    let source = json!({"edition":"a".repeat(64),"revision":"b".repeat(64),"viewport":"1280 × 800 × dark","private":"never saved"});
    let mut draft = shelf.begin(Some(&source)).unwrap();
    let id = draft.id().to_owned();
    assert_eq!(draft.push_frame(b"frame 0").unwrap(), 0);
    assert_eq!(draft.push_frame(b"frame 1").unwrap(), 1);
    draft
        .checkpoint(
            &[10., 50.],
            &json!([{"time":0,"caption":"Verified","expected":"not checkpointed"}]),
            2,
            90.,
        )
        .unwrap();
    draft.push_frame(b"unverified frame").unwrap();
    assert_eq!(shelf.list().unwrap(), json!([]));
    assert!(shelf.discard(&id).unwrap_err().contains("in use"));
    drop(draft);
    assert_eq!(shelf.list().unwrap()[0]["steps"], 1);
    assert!(!shelf_root.join(&id).join("2.jpg").exists());
    let checkpoint = fs::read_to_string(shelf_root.join(&id).join("checkpoint.json")).unwrap();
    assert!(!checkpoint.contains("never saved") && !checkpoint.contains("not checkpointed"));

    let cancel = Cell::new(false);
    let failed = shelf.recover(
        &id,
        || cancel.get(),
        |_, _, _, _| {
            cancel.set(true);
            Ok(DraftMedia {
                video: vec![1],
                captions: String::new(),
                walkthrough: String::new(),
            })
        },
    );
    assert!(failed.unwrap_err().contains("still available"));
    assert_eq!(shelf.list().unwrap()[0]["steps"], 1);
    let output = shelf
        .recover(
            &id,
            || false,
            |scratch, frames, chapters, end| {
                assert_eq!(fs::read(scratch.join("0.jpg")).unwrap(), b"frame 0");
                assert_eq!(fs::read(scratch.join("1.jpg")).unwrap(), b"frame 1");
                assert!(!scratch.join("2.jpg").exists());
                assert_eq!(frames, &[10., 50.]);
                assert_eq!(end, 90.);
                Ok(DraftMedia {
                    video: vec![1, 2],
                    captions: captions(chapters, 0.08)?,
                    walkthrough: walkthrough(chapters)?,
                })
            },
        )
        .unwrap();
    assert_eq!(fs::read(output.join("draft.mp4")).unwrap(), vec![1, 2]);
    assert!(
        fs::read_to_string(output.join("README.txt"))
            .unwrap()
            .contains("1 of 2 steps")
    );
    assert_eq!(shelf.list().unwrap(), json!([]));
    assert!(!shelf_root.join(id).exists());
}

#[test]
fn changed_frames_and_symlinks_cannot_be_recovered_but_draft_can_be_discarded() {
    let root = tempfile::tempdir().unwrap();
    let shelf_root = root.path().join("shelf");
    let shelf = RecoveryShelf::new(&shelf_root, root.path());
    let mut draft = shelf.begin(None).unwrap();
    let id = draft.id().to_owned();
    draft.push_frame(b"fixture").unwrap();
    draft
        .checkpoint(&[40.], &json!([{"time":0,"caption":"Reviewed"}]), 1, 90.)
        .unwrap();
    draft.finish().unwrap();
    let path = shelf_root.join(&id).join("0.jpg");
    fs::write(&path, b"changed").unwrap();
    let recover = || {
        shelf.recover(
            &id,
            || false,
            |_, _, _, _| panic!("unverified bytes reached the encoder"),
        )
    };
    assert!(recover().unwrap_err().contains("saved frame changed"));
    fs::remove_file(&path).unwrap();
    let outside = root.path().join("outside");
    fs::write(&outside, b"fixture").unwrap();
    symlink(&outside, &path).unwrap();
    assert!(recover().unwrap_err().contains("saved frame changed"));
    assert!(shelf.discard("../outside").is_err());
    shelf.discard(&id).unwrap();
    assert_eq!(fs::read(outside).unwrap(), b"fixture");
}

#[test]
fn compatible_interrupted_checkpoint_retains_legacy_frames_in_private_folder() {
    let root = tempfile::tempdir().unwrap();
    let shelf = RecoveryShelf::new(&root.path().join("shelf"), root.path());
    let mut draft = shelf.begin(None).unwrap();
    let id = draft.id().to_owned();
    draft.push_frame(b"fixture").unwrap();
    draft
        .checkpoint(&[40.], &json!([{"time":0,"caption":"Reviewed"}]), 1, 90.)
        .unwrap();
    draft.finish().unwrap();
    let path = root.path().join("shelf").join(&id);
    use std::os::unix::fs::PermissionsExt as _;
    fs::set_permissions(path.join("0.jpg"), fs::Permissions::from_mode(0o644)).unwrap();
    files::write(&path.join("owner"), b"2147483647").unwrap();
    assert_eq!(shelf.list().unwrap()[0]["steps"], 1);
    shelf
        .recover(
            &id,
            || false,
            |scratch, _, _, _| {
                assert_eq!(fs::read(scratch.join("0.jpg")).unwrap(), b"fixture");
                Ok(DraftMedia {
                    video: vec![1],
                    captions: "WEBVTT\n\n".into(),
                    walkthrough: String::new(),
                })
            },
        )
        .unwrap();
    assert!(!path.exists());
}
