//! The trusted planner is the sole command source. No HTTP listener or file server.
use super::{Cell, SavedTake, Session, Value, json, shelf};
use crate::rehearse::browser::Browser;
use base64::{Engine, engine::general_purpose::STANDARD};
use tokio::time::{Duration, sleep, timeout};

const SCRIPT: &str = include_str!("planner.js");
const CLOSED: &str = "Close and reopen the local planner.";
const STOPPED: &str = "Stopped. Rehearse again in a fresh workspace.";

async fn evaluate(page: &mut Browser, expression: &str) -> Result<Value, String> {
    let guarded = format!(
        "(()=>{{if(window!==top||location.href.split('#')[0]!=='http://127.0.0.1:7831/?personal')throw Error();return ({expression})}})()"
    );
    timeout(Duration::from_secs(8), page.evaluate_demo(&guarded))
        .await
        .map_err(|_| CLOSED)?
}

async fn finish(
    page: &mut Browser,
    id: u64,
    result: Result<Value, String>,
    take: Option<&SavedTake>,
) -> Result<(), String> {
    let (value, error) = match result {
        Ok(v) => (v, Value::Null),
        Err(e) => (Value::Null, json!(e)),
    };
    let mut captions = &Value::Null;
    if let Some(take) = take {
        for part in take.video.chunks(384 * 1024) {
            evaluate(
                page,
                &format!("vkPlanner.chunk('{}')", STANDARD.encode(part)),
            )
            .await?;
        }
        captions = &take.report["captions"];
    }
    evaluate(
        page,
        &format!("vkPlanner.finish({id},{value},{error},{captions})"),
    )
    .await?;
    Ok(())
}

async fn next(page: &mut Browser) -> Result<Value, String> {
    sleep(Duration::from_millis(60)).await;
    evaluate(page, "vkPlanner.next()").await
}

fn drafts(home: &std::path::Path, current: Option<&str>) -> Result<Value, String> {
    let mut list = shelf(home).list()?;
    if let Some(id) = current
        && let Some(rows) = list.as_array_mut()
    {
        rows.retain(|row| row["id"] != id);
    }
    Ok(list)
}

async fn init(page: &mut Browser, config: Value) -> Result<(), String> {
    timeout(Duration::from_secs(12), async {
        while evaluate(page, "!!document.querySelector('header')").await? != true {
            sleep(Duration::from_millis(60)).await;
        }
        let script = SCRIPT.trim_end().trim_end_matches(';');
        evaluate(page, &format!("({script})({config})")).await
    })
    .await
    .map_err(|_| CLOSED)??;
    Ok(())
}

async fn serve(page: &mut Browser, state: &mut Session) -> Result<(), String> {
    let home = state.home.clone();
    loop {
        let message = next(page).await?;
        if message.is_null() {
            continue;
        }
        let id = message["id"].as_u64().ok_or(CLOSED)?;
        let action = message["action"].as_str().ok_or(CLOSED)?;
        if action == "drafts" || action == "stop" {
            let response = if action == "drafts" {
                drafts(&home, state.current())
            } else {
                Ok(Value::Null)
            };
            finish(page, id, response, None).await?;
            continue;
        }
        let active = state.current().map(str::to_owned);
        let progress = Cell::new((0, 0));
        let result = {
            let future = state.act(action, &message["data"], &progress);
            tokio::pin!(future);
            loop {
                tokio::select! {
                    result=&mut future=>break result,
                    _=sleep(Duration::from_millis(60))=>{
                        let request=evaluate(page,"vkPlanner.next()").await?;
                        let (step,total)=progress.take();
                        if step>0{
                            evaluate(page,&format!("window.dispatchEvent(new CustomEvent('demoProgress',{{detail:{{step:{step},total:{total}}}}}))")).await?;
                        }
                        if request.is_null(){continue}
                        let other=request["id"].as_u64().ok_or(CLOSED)?;
                        match request["action"].as_str(){
                            Some("stop")=>{finish(page,other,Ok(Value::Null),None).await?;break Err(STOPPED.into())}
                            Some("drafts")=>finish(page,other,drafts(&home,active.as_deref()),None).await?,
                            _=>finish(page,other,Err("A run is in progress.".into()),None).await?
                        }
                    }
                }
            }
        };
        let preview = if action == "record" && result.is_ok() {
            state.take.as_ref()
        } else {
            None
        };
        finish(page, id, result, preview).await?;
    }
}

pub(super) async fn run(mut state: Session) -> Result<(), String> {
    let config = state.initial().await?;
    let mut page = Browser::open_planner().await?;
    init(&mut page, config).await?;
    let outcome = serve(&mut page, &mut state).await;
    if page.planner_closed() {
        Ok(())
    } else {
        outcome
    }
}

#[test]
#[ignore = "Opens a fresh local Chrome window and runs FFmpeg and ffprobe."]
fn planner_records_and_saves_launch_demo() {
    tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap().block_on(async{
        let root=tempfile::tempdir().unwrap();
        let mut state=Session{home:root.path().into(),manifest:None,receipt:None,take:None};
        let mut page=Browser::open_planner().await.unwrap();
        init(&mut page,Value::Null).await.unwrap();
        let plan=include_str!("../../../../docs/v7/examples/launch-demo.json");
        let driver=r#"(()=>{
            const get=s=>document.querySelector(s), status=()=>get('[data-plan-status]')?.textContent || '';
            let stage=0;
            const timer=setInterval(()=>{
              try{
                const picker=get('[data-load-plan]');
                if(!picker)return;
                if(stage===0){
                    const dt=new DataTransfer();
                    dt.items.add(new File([JSON.stringify(PLAN)],'plan.json',{type:'application/json'}));
                    picker.files=dt.files;
                    picker.dispatchEvent(new Event('change'));
                    stage++;
                }else if(stage===1 && status().startsWith('Plan opened')){
                    const field=get('[data-key=title] input');
                    field.value='Launch schedule';
                    field.dispatchEvent(new Event('input',{bubbles:true}));
                    get('[data-plan=rehearse]').click();
                    stage++;
                }else if(stage===2 && !get('[data-plan=record]').disabled){
                    get('[data-plan=record]').click();
                    stage++;
                }else if(stage===3 && get('[data-preview] video')?.duration>0){
                    const video=get('[data-preview] video');
                    video.textTracks[0].mode='showing';
                    if(video.textTracks[0].cues?.length!==3)return;
                    [...get('[data-preview]').querySelectorAll('button')].find(b=>b.textContent==='Save recording and files').click();
                    stage++;
                }else if(stage===4 && status().startsWith('Saved in ')){
                    clearInterval(timer);
                    window.vkPlanner.next=()=>{throw Error('test finished')};
                }
              }catch(e){window.testError=e.message;clearInterval(timer)}
              window.testStage=stage;
            },80);
            return true
        })()"#.replace("PLAN",plan);
        evaluate(&mut page,&driver).await.unwrap();
        let _=timeout(Duration::from_secs(50),serve(&mut page,&mut state)).await;
        let result=evaluate(&mut page,"[window.testStage,window.testError,document.querySelector('[data-plan-status]')?.textContent]").await.unwrap();
        assert!(result[2].as_str().is_some_and(|s|s.starts_with("Saved in ")), "{result}");
        let take=state.take.as_ref().unwrap();
        let (selection,path)=take.saved.as_ref().unwrap();
        assert_eq!(selection.as_array().unwrap().len(),3);
        assert_eq!(std::fs::read(path.join("demo.mp4")).unwrap(),take.video);
        assert_eq!(drafts(root.path(),None).unwrap(),json!([]));
        let request=json!({"name":take.report["name"],"selection":selection});
        let path=path.clone();
        assert_eq!(state.act("save",&request,&Cell::default()).await.unwrap(),json!(path));
    });
}
