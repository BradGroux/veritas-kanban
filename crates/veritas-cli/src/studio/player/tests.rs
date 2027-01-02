use super::*;

struct Evidence {
    frames: usize,
    last: f64,
    checkpoints: usize,
}

impl Sink for Evidence {
    fn frame(&mut self, jpeg: &[u8], seconds: f64) -> Result<(), String> {
        assert!(jpeg.starts_with(&[0xff, 0xd8]));
        assert!(seconds >= self.last);
        self.last = seconds;
        self.frames += 1;
        Ok(())
    }

    fn checkpoint(&mut self, chapters: &Value, end_seconds: f64) -> Result<(), String> {
        self.checkpoints += 1;
        assert_eq!(chapters.as_array().unwrap().len(), self.checkpoints);
        assert!(end_seconds >= self.last);
        Ok(())
    }
}

#[tokio::test]
async fn local_studio_checks_navigation_replay_receipts_and_private_fields() {
    let plan = json!({
        "version":1,"goal":"Inspect the sample form","audience":"Fixture readers",
        "environment":"local","fixture":"sample","start":"entry","width":640,"height":480,
        "steps":[
            {"control":"Open form","expected":"Form ready","pause":1},
            {"control":"Sample name","input":"sample","expected":"Name ready","pause":1}
        ],
    });
    let values = json!({"sample":"Aya"});
    let mut files = BTreeMap::from([
        ("entry.html".to_owned(), b"<a href='/form.html'>Open form</a>".to_vec()),
        (
            "form.html".to_owned(),
            b"<p>Form ready</p><label>Sample name<input></label><output></output>              <script>document.querySelector('input').addEventListener('input',e=>{                document.querySelector('output').textContent=e.target.value==='Aya'?'Name ready':''              })</script>"
                .to_vec(),
        ),
    ]);
    let fixture = Fixture::Fictional {
        entry: "entry.html".into(),
        files: files.clone(),
    };
    let opening = inspect(&plan, &fixture, "light").await.unwrap();
    assert_eq!(opening["controls"][0]["name"], "Open form");
    assert!(!opening.to_string().contains("Aya"));
    let receipt = rehearse(&plan, &fixture, &values, "light").await.unwrap();
    assert_eq!(receipt["actions"].as_array().unwrap().len(), 2);
    assert_ne!(receipt["actions"][0], receipt["actions"][1]);
    assert!(!receipt.to_string().contains("Aya"));

    let mut sink = Evidence {
        frames: 0,
        last: 0.0,
        checkpoints: 0,
    };
    let changed = record(
        &plan,
        &fixture,
        &json!({"sample":"Eli"}),
        "light",
        &receipt,
        &mut sink,
    )
    .await;
    assert_eq!(
        changed.err().as_deref(),
        Some("Rehearse again. Check data.")
    );
    assert_eq!(sink.frames, 0);
    let take = record(&plan, &fixture, &values, "light", &receipt, &mut sink)
        .await
        .unwrap();
    assert_eq!(take.report["actions"], receipt["actions"]);
    assert_eq!(take.report["outcomes"], receipt["outcomes"]);
    assert_eq!(take.report["chapters"][0]["time"], 0.0);
    assert_eq!(take.stills.len(), 2);
    assert_eq!(sink.checkpoints, 2);
    assert!(sink.frames >= 43);
    assert!(!take.report.to_string().contains("Aya"));

    files.insert(
        "entry.html".into(),
        b"<input type=password><button>Open form</button>".to_vec(),
    );
    let private = Fixture::Fictional {
        entry: "entry.html".into(),
        files,
    };
    assert_eq!(
        inspect(&plan, &private, "light").await.err().as_deref(),
        Some("Remove private fields and embedded pages from the fixture.")
    );
}
