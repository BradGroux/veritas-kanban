use std::f64::consts::PI;

use serde_json::{Value, json};
use tokio::time::{Duration, Instant, timeout};

use super::{Player, Sink, Step};

pub(super) struct Area {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

impl Area {
    pub(super) fn read(value: &Value) -> Result<Self, String> {
        fn coordinate(value: &Value, name: &str) -> Result<f64, String> {
            value[name]
                .as_f64()
                .filter(|number| number.is_finite())
                .ok_or_else(|| "The control or result disappeared.".into())
        }
        let area = Self {
            x: coordinate(value, "x")?,
            y: coordinate(value, "y")?,
            width: coordinate(value, "width")?,
            height: coordinate(value, "height")?,
        };
        if area.width <= 0.0 || area.height <= 0.0 {
            return Err("The control or result disappeared.".into());
        }
        Ok(area)
    }

    pub(super) fn center(&self) -> (f64, f64) {
        (self.x + self.width / 2.0, self.y + self.height / 2.0)
    }
}

pub(super) async fn overlay(
    player: &mut Player,
    action: &str,
    area: &Value,
    x: f64,
    y: f64,
    caption: &str,
) -> Result<(), String> {
    player
        .page(
            action,
            &json!({"area":area,"pointer":{"x":x,"y":y},"caption":caption}),
        )
        .await?;
    Ok(())
}

pub(super) struct Capture<'a> {
    sink: &'a mut dyn Sink,
    started: Option<Instant>,
    position: (f64, f64),
    pub(super) chapters: Vec<Value>,
    pub(super) stills: Vec<Vec<u8>>,
}

impl<'a> Capture<'a> {
    pub(super) fn new(sink: &'a mut dyn Sink) -> Self {
        Self {
            sink,
            started: None,
            position: (24.0, 24.0),
            chapters: Vec::new(),
            stills: Vec::new(),
        }
    }

    fn elapsed(&self) -> f64 {
        self.started
            .map_or(0.0, |start| start.elapsed().as_secs_f64())
    }

    pub(super) fn start_step(&mut self, spec: &Value, step: &Step<'_>) {
        let mut chapter = json!({
            "control":step.control,"time":self.elapsed(),"caption":step.caption,"expected":step.expected,
        });
        if let Some(input) = step.input {
            chapter["input"] = json!(input);
        }
        if let Some(source) = spec["sourceEdition"].as_str() {
            chapter["sourceEdition"] = json!(source);
        }
        self.chapters.push(chapter);
    }

    pub(super) async fn glide(
        &mut self,
        player: &mut Player,
        area: &Value,
        caption: &str,
        count: u32,
        beside: bool,
    ) -> Result<(), String> {
        let subject = Area::read(area)?;
        let (mut x, y) = subject.center();
        if beside {
            x = if subject.x >= 24.0 {
                subject.x - 13.0
            } else {
                (subject.x / 2.0).max(10.0)
            };
        }
        let from = self.position;
        for index in 1..=count {
            let fraction = (1.0 - (PI * f64::from(index) / f64::from(count)).cos()) / 2.0;
            let (left, top) = (
                from.0 + (x - from.0) * fraction,
                from.1 + (y - from.1) * fraction,
            );
            self.position = (left, top);
            player.browser.studio_pointer(left, top).await?;
            self.frame(player, area, caption).await?;
        }
        Ok(())
    }

    pub(super) async fn frame(
        &mut self,
        player: &mut Player,
        area: &Value,
        caption: &str,
    ) -> Result<(), String> {
        overlay(
            player,
            "paint",
            area,
            self.position.0,
            self.position.1,
            caption,
        )
        .await?;
        let jpeg = screenshot(player).await?;
        if self.started.is_none() {
            self.started = Some(Instant::now());
        }
        let time = self.elapsed();
        self.sink.frame(&jpeg, time)
    }

    pub(super) async fn still(&mut self, player: &mut Player) -> Result<(), String> {
        self.stills.push(screenshot(player).await?);
        Ok(())
    }

    pub(super) fn checkpoint(&mut self) -> Result<(), String> {
        let end_seconds = self.elapsed();
        self.sink.checkpoint(&json!(self.chapters), end_seconds)
    }
}

async fn screenshot(player: &mut Player) -> Result<Vec<u8>, String> {
    timeout(Duration::from_secs(5), player.browser.capture_demo())
        .await
        .map_err(|_| "The browser did not capture the frame.")?
}
