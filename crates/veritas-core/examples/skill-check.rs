//! Output deterministic projections for the offline 44-case comparison.
//! No provider is contacted, and this cannot change product settings.
use serde_json::{Value, json};
use std::io;
use veritas_core::library::trial;

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let doc: Value = serde_json::from_reader(io::stdin().lock())?;
    let cases = trial::cases(&doc["starters"], &doc["requests"])?;
    let list = |key: &str| doc[key].as_array().ok_or("Missing fixture rows.");
    let rows = list("rows")?;
    let baseline = trial::prepare(&cases, "baseline")?;
    let guided = trial::prepare(&cases, "guided")?;
    let paired = trial::compare(&cases, list("baseline")?, list("guided")?)?;
    let template = trial::qualification_template(&cases, &doc["config"])?;
    let mut observations = Vec::new();
    for scenario in list("scenarios")? {
        let ratings = scenario["ratings"]
            .as_array()
            .ok_or("Missing observations.")?;
        let metrics = scenario["metrics"]
            .as_array()
            .ok_or("Missing measurements.")?;
        observations.push(json!({
            "byCase":trial::assess(&cases,ratings,true)?,
            "bySkill":trial::assess(&cases,ratings,false)?,
            "qualification":trial::qualify(&cases,&doc["config"],ratings,metrics)?,
        }));
    }
    serde_json::to_writer(
        io::stdout().lock(),
        &json!({"cases":cases,"baseline":baseline,"guided":guided,
        "paired":paired,"template":template,"unscored":trial::assess(&cases,rows,false)?,"observations":observations}),
    )?;
    Ok(())
}
