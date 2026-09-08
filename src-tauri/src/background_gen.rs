//! Generate a character's background from a short player-facing questionnaire.
//!
//! The creator's Background step asks the player half a dozen easy questions — what campaign,
//! what kind of character, how they like to play. It does NOT ask the questions that actually
//! make a backstory usable at a table, because those are hard to answer cold and asking them is
//! how you get a blank stare and "uh, I'm an orphan":
//!
//!   Who raised you, and what did they teach you that you've since rejected?
//!   What happened that made you leave — and why THEN, not a year earlier?
//!   What did you do that you'd never tell the party about?
//!   Name someone who wants you ruined, and why.
//!   What do you want badly enough to get someone killed over?
//!   What's the tic the table remembers after session one?
//!   Which other PC did you know before, and what do you owe each other?
//!   What moment does the PLAYER want their character to have?
//!
//! The model answers those eight itself, from the player's easy answers, and writes the
//! background out of them. That inversion is the whole feature: the player supplies taste, the
//! model supplies the interrogation.
//!
//! Runs through `ask_ingest_once`, so it obeys whichever engine the user has configured (Claude,
//! Codex, Gemini or a local server) instead of hardwiring one.

use serde::{Deserialize, Serialize};

/// The player's own answers. Every field is optional prose — a player who fills in two of these
/// still gets a background, and one who fills in none gets something generic rather than an
/// error. Nothing here is a rules input; it is all taste.
#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackgroundBrief {
    /// "Curse of Strahd", "homebrew pirate game", "no idea yet".
    pub campaign: String,
    /// The character they picture — "a washed-up duellist who talks too much".
    pub concept: String,
    /// How they like to play: combat, talking, exploring, scheming, comic relief.
    pub playstyle: String,
    /// Tone for the past: heroic, bittersweet, grim, mysterious, comic.
    pub tone: String,
    /// Anything they definitely want in, or definitely do not want.
    pub wants: String,
    /// Other players' characters they already know about, for the party-tie question.
    pub party: String,
}

/// What the creator writes into `backgroundCustom`. Field names match the TS type exactly so the
/// frontend can apply the result without a translation layer.
#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GeneratedBackground {
    /// The character's own name. The creator asks for this on its LAST page, by which point a
    /// player who wanted the machine to do the work has already had it write their whole history
    /// and is then asked to invent a name for the person in it.
    pub name: String,
    /// One of the nine, validated — see `ALIGNMENTS`. Anything else falls back to True Neutral
    /// rather than reaching a Select that has no such option and silently showing the wrong one.
    pub alignment: String,
    pub personality_traits: String,
    pub ideals: String,
    pub bonds: String,
    pub flaws: String,
    pub backstory: String,
}

/// Must match StepReview's own list exactly — this value goes straight into a `<Select>` built
/// from it, and a near-miss ("Neutral" or "lawful good") renders as no selection at all.
const ALIGNMENTS: [&str; 9] = [
    "Lawful Good", "Neutral Good", "Chaotic Good",
    "Lawful Neutral", "True Neutral", "Chaotic Neutral",
    "Lawful Evil", "Neutral Evil", "Chaotic Evil",
];

/// Case-insensitive, because a model that returns "lawful good" got the answer right and only the
/// capitalisation wrong, and dropping that to True Neutral would be throwing away a good answer.
fn normalize_alignment(s: &str) -> String {
    let t = s.trim();
    ALIGNMENTS
        .iter()
        .find(|a| a.eq_ignore_ascii_case(t))
        .map(|a| a.to_string())
        .unwrap_or_else(|| "True Neutral".to_string())
}

/// The eight questions the model must answer for itself. Kept as one const so the prompt and any
/// future critique pass cannot drift apart.
const HIDDEN_QUESTIONS: &str = "\
1. Who raised them, and what did those people teach them that they have since rejected? (Origin plus a built-in internal conflict.)
2. What happened that made them leave — and why at that exact moment, rather than a year earlier? The \"why now\" is what makes a character feel in motion. (Answer it in the prose without ever using the words \"why now\" or emphasising \"then\" — a model told to stress a word has a habit of stressing it back at the reader.)
3. What did they do that they would never tell the party about? Every secret is a future scene.
4. Someone wants them ruined. Give that person a NAME and a reason — a villain the DM can use, pre-loaded with stakes.
5. What do they want badly enough to get someone killed over? Motivation with teeth, not \"seeks adventure\".
6. What is the one habit or tic the table will remember after session one? This is the difference between a character and a stat block.
7. Which other party member did they know before this, and what do the two of them owe each other?
8. What moment does the PLAYER want this character to have at some point?";

fn brief_line(label: &str, value: &str) -> String {
    let v = value.trim();
    if v.is_empty() {
        format!("- {label}: (not answered — decide something that fits the rest)\n")
    } else {
        format!("- {label}: {v}\n")
    }
}

/// Pure, so the prompt can be asserted in tests without running a model.
///
/// `existing` and `backstory_only` are the two things the Background step's second entry point needs.
///
/// `existing` is what the player has already written by HAND — their traits, ideal, bond, flaw,
/// name, alignment. A player who picked those and then asks only for a backstory is asking for a
/// past that explains the character they already built, so those lines go in as fixed facts. Left
/// empty they are simply absent, which is the questionnaire's original behaviour.
///
/// `backstory_only` drops name/alignment/traits from the ask entirely. Generating them and then
/// throwing them away would both spend the model's attention on text nobody reads and invite it
/// to write a backstory that argues for the ideal it just invented rather than the one on screen.
pub fn build_prompt_opts(
    brief: &BackgroundBrief,
    race: &str,
    class: &str,
    background: &str,
    existing: &str,
    backstory_only: bool,
) -> String {
    // "Surprise me" sends nothing at all. Six lines of "(not answered)" read as six failures and
    // pull the model toward hedging; saying plainly that inventing it IS the job gets a character
    // with opinions instead of one assembled from the safest option in each slot.
    let nothing_answered = [
        &brief.campaign, &brief.concept, &brief.playstyle, &brief.tone, &brief.wants, &brief.party,
    ]
    .iter()
    .all(|s| s.trim().is_empty());

    let mut who = String::new();
    if !race.trim().is_empty() {
        who.push_str(&format!("- Race/species: {}\n", race.trim()));
    }
    if !class.trim().is_empty() {
        who.push_str(&format!("- Class: {}\n", class.trim()));
    }
    if !background.trim().is_empty() {
        who.push_str(&format!("- Background: {} (their background's mechanics are already chosen; write fiction that fits it)\n", background.trim()));
    }

    // The player's own words about their own character outrank anything the model would invent,
    // so they sit directly under the mechanics and are labelled as settled rather than suggested.
    let already = if existing.trim().is_empty() {
        String::new()
    } else {
        format!(
            "\nALREADY WRITTEN BY THE PLAYER — THESE ARE FIXED\nTreat every line as true and write \
a past that EARNS it. Do not contradict any of it, do not replace it, and do not quote it back \
as a list — the backstory should read like the history these lines came out of.\n{}\n",
            existing.trim()
        )
    };

    let output = if backstory_only {
        "- Write ONLY the backstory: 150-250 words. The player is writing their own name, \
alignment, personality traits, ideal, bond and flaw by hand — do not invent replacements and do \
not restate theirs as a list.
- Do NOT annotate or label anything — no \"(Bittersweet)\", no question numbers. This goes \
straight onto a character sheet and is read as the character's own words.

Reply with ONLY a JSON object, no prose around it, no code fence:
{\"backstory\": \"...\"}"
    } else {
        "- Backstory: 150-250 words. The four trait fields: ONE sentence each, in the player's \
voice, the way the Player's Handbook writes them.
- Do NOT annotate or label any field — no \"(Bittersweet)\", no \"(Ideal)\", no question numbers. \
These go straight onto a character sheet and are read as the character's own words.
- NAME them. A name that belongs to this species and this world, that a table can say out loud \
every week, and that matches the person you just wrote. Use the same name the backstory uses.
- Give them an ALIGNMENT, exactly one of: Lawful Good, Neutral Good, Chaotic Good, Lawful \
Neutral, True Neutral, Chaotic Neutral, Lawful Evil, Neutral Evil, Chaotic Evil. Pick the one \
their history actually argues for, not the safest one.

Reply with ONLY a JSON object, no prose around it, no code fence:
{\"name\": \"...\", \"alignment\": \"...\", \"personalityTraits\": \"...\", \"ideals\": \"...\", \
\"bonds\": \"...\", \"flaws\": \"...\", \"backstory\": \"...\"}"
    };

    format!(
        "You are writing a Dungeons & Dragons 5e character's background for the player who will \
play them. Write it to be USED at a table: a DM should be able to read it once and immediately \
have three things to do with it.

WHAT THE PLAYER TOLD YOU
{brief}{freehand}
WHO THEY ARE MECHANICALLY
{who}{already}
ANSWER THESE EIGHT QUESTIONS YOURSELF, FROM WHAT THE PLAYER SAID. Do not ask the player any of \
them and do not print them or their answers as a list — they are the skeleton the writing hangs \
on, and every one of them must be visible in the finished text.

{questions}

RULES
- Invent concrete PROPER NOUNS: people, a town, an organisation. \"A merchant\" is unusable; \
\"Halvard Crane, who runs the Weighbridge\" is a scene waiting to happen.
- Keep it playable at level 1. No lost heirs to thrones, no slain gods, no character who was \
already a legend. Small, specific and personal beats epic.
- Respect anything the player said they want or do not want. If they named another party member, \
question 7 must use that character by name.
- Write in second person (\"you\"), the way a background reads on a sheet.
{output}",
        brief = format!(
            "{}{}{}{}{}{}",
            brief_line("Campaign or setting", &brief.campaign),
            brief_line("The character they picture", &brief.concept),
            brief_line("How they like to play", &brief.playstyle),
            brief_line("Tone they want", &brief.tone),
            brief_line("Wants / does not want", &brief.wants),
            brief_line("Other party members they know", &brief.party),
        ),
        freehand = if nothing_answered {
            "\nThe player answered NOTHING — they asked you to surprise them. Inventing all of it \
is the job, so commit: pick a specific setting, a specific person, a specific mess they are in, \
and make every part of it point at the same character. A vague answer is the only wrong one here.\n"
        } else {
            ""
        },
        who = if who.is_empty() { "- (not chosen yet)\n".to_string() } else { who },
        already = already,
        questions = HIDDEN_QUESTIONS,
        output = output,
    )
}

/// Pull the object out of whatever the model wrapped it in. Models fence JSON roughly half the
/// time however plainly you ask them not to, and a fence is not a failure worth showing a player.
fn extract_json_object(s: &str) -> &str {
    match (s.find('{'), s.rfind('}')) {
        (Some(a), Some(b)) if b > a => &s[a..=b],
        _ => s,
    }
}

/// Parse the reply. Pure and separately testable, because the failure everybody actually hits is
/// a well-formed object with one field missing, not malformed JSON.
pub fn parse_reply(reply: &str) -> Result<GeneratedBackground, String> {
    let v: serde_json::Value = serde_json::from_str(extract_json_object(reply))
        .map_err(|e| format!("The model's reply wasn't valid JSON ({e}). Try Regenerate."))?;
    let get = |k: &str| v.get(k).and_then(|x| x.as_str()).unwrap_or("").trim().to_string();
    let out = GeneratedBackground {
        name: get("name"),
        alignment: normalize_alignment(&get("alignment")),
        personality_traits: get("personalityTraits"),
        ideals: get("ideals"),
        bonds: get("bonds"),
        flaws: get("flaws"),
        backstory: get("backstory"),
    };
    // A background with no backstory is the one outcome worth refusing: the four trait lines can
    // be edited by hand in a minute, the backstory is the part the player asked for.
    if out.backstory.is_empty() {
        return Err("The model didn't return a backstory. Try Regenerate.".into());
    }
    Ok(out)
}

/// Async + spawn_blocking: this shells out to a CLI that takes 10-40 seconds, and a sync command
/// would run it on the main thread and freeze the creator.
#[tauri::command]
pub async fn generate_character_background(
    brief: BackgroundBrief, race: String, class: String, background: String,
    // Both optional so the existing callers — the questionnaire and "Make one for me" — keep
    // working untouched; only the Backstory field's own button sends them.
    existing: Option<String>, backstory_only: Option<bool>,
) -> Result<GeneratedBackground, String> {
    tokio::task::spawn_blocking(move || {
        let prompt = build_prompt_opts(
            &brief, &race, &class, &background,
            existing.as_deref().unwrap_or(""),
            backstory_only.unwrap_or(false),
        );
        let reply = crate::local_llm::ask_ingest_once(prompt, Some("opus"), true)?;
        parse_reply(&reply)
    })
    .await
    .map_err(|e| format!("background generation panicked: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The questionnaire's own call: no hand-written lines, every field wanted.
    fn build_prompt(brief: &BackgroundBrief, race: &str, class: &str, background: &str) -> String {
        build_prompt_opts(brief, race, class, background, "", false)
    }

    fn brief() -> BackgroundBrief {
        BackgroundBrief {
            campaign: "Curse of Strahd".into(),
            concept: "a washed-up duellist".into(),
            playstyle: "talking my way out of things".into(),
            tone: "bittersweet".into(),
            wants: "no dead-family origin please".into(),
            party: "Mira the cleric".into(),
        }
    }

    /// The eight questions must reach the model, and the instruction NOT to ask them must reach it
    /// too. Losing either one silently turns this back into a generic "write me a backstory".
    #[test]
    fn prompt_carries_all_eight_hidden_questions_and_forbids_asking_them() {
        let p = build_prompt(&brief(), "Human", "Bard", "Entertainer");
        for needle in [
            "Who raised them",
            "why at that exact moment",
            "never tell the party",
            "wants them ruined",
            "killed over",
            "habit or tic",
            "which other party member",
            "moment does the PLAYER want",
        ] {
            assert!(
                p.to_lowercase().contains(&needle.to_lowercase()),
                "prompt lost the hidden question {needle:?}"
            );
        }
        assert!(p.contains("Do not ask the player any of them"));
        assert!(p.contains("Curse of Strahd") && p.contains("Mira the cleric"));
        assert!(p.contains("Human") && p.contains("Bard") && p.contains("Entertainer"));
    }

    /// A half-filled questionnaire is the normal case, not an error case.
    #[test]
    fn unanswered_questions_become_an_instruction_rather_than_a_blank() {
        let mut b = BackgroundBrief::default();
        b.concept = "a tired sellsword".into();
        let p = build_prompt(&b, "", "", "");
        assert!(p.contains("a tired sellsword"));
        assert!(p.contains("(not answered — decide something that fits the rest)"));
        assert!(p.contains("- (not chosen yet)"));
    }

    /// "Surprise me" sends an empty brief. Six "(not answered)" lines pull the model toward the
    /// safest option in every slot, so the empty case has to say that inventing it IS the job.
    #[test]
    fn an_entirely_empty_brief_asks_the_model_to_commit() {
        let p = build_prompt(&BackgroundBrief::default(), "Dwarf", "Cleric", "Acolyte");
        assert!(p.contains("they asked you to surprise them"));
        assert!(p.contains("A vague answer is the only wrong one here"));
        // Still a real character, not a blank one: race/class/background and the eight questions
        // all still reach the model.
        assert!(p.contains("Dwarf") && p.contains("Cleric"));
        assert!(p.contains("Who raised them"));
    }

    /// One answered field means the player is steering, so the surprise-me licence must NOT fire.
    #[test]
    fn one_answer_is_enough_to_turn_the_surprise_licence_off() {
        let mut b = BackgroundBrief::default();
        b.tone = "grim".into();
        assert!(!build_prompt(&b, "", "", "").contains("surprise them"));
    }

    /// Backstory-only is asked for from the Backstory field itself, next to traits the player has
    /// already written. Leaking the name/alignment/trait instructions into that ask is how you get
    /// a backstory that argues for an ideal the player never chose.
    #[test]
    fn backstory_only_drops_the_fields_the_player_is_writing_by_hand() {
        let p = build_prompt_opts(&brief(), "Elf", "Rogue", "Criminal", "", true);
        assert!(p.contains("Write ONLY the backstory"));
        assert!(p.contains("{\"backstory\": \"...\"}"));
        for gone in ["NAME them", "Give them an ALIGNMENT", "personalityTraits"] {
            assert!(!p.contains(gone), "backstory-only prompt still asks for {gone:?}");
        }
        // The eight questions and the player's answers are still the whole point of the feature.
        assert!(p.contains("Who raised them") && p.contains("Curse of Strahd"));
    }

    /// Traits the player typed are facts about their character, not suggestions. A backstory that
    /// contradicts the bond on the same page is worse than no backstory.
    #[test]
    fn hand_written_lines_reach_the_model_as_fixed() {
        let existing = "- Bond: I owe Mira my life\n- Flaw: I cannot walk past a wager";
        let p = build_prompt_opts(&brief(), "Elf", "Rogue", "Criminal", existing, true);
        assert!(p.contains("ALREADY WRITTEN BY THE PLAYER"));
        assert!(p.contains("I owe Mira my life") && p.contains("cannot walk past a wager"));
        assert!(p.contains("Do not contradict any of it"));

        // Absent by default: the questionnaire must not grow a heading over nothing.
        assert!(!build_prompt(&brief(), "Elf", "Rogue", "Criminal").contains("ALREADY WRITTEN"));
    }

    /// Alignment lands in a Select built from these exact nine strings — a near-miss renders as no
    /// selection at all, which looks like the field silently failing.
    #[test]
    fn alignment_is_normalised_to_one_of_the_nine_or_falls_back() {
        assert_eq!(normalize_alignment("chaotic good"), "Chaotic Good");
        assert_eq!(normalize_alignment("  Lawful Evil  "), "Lawful Evil");
        assert_eq!(normalize_alignment("Neutral"), "True Neutral");
        assert_eq!(normalize_alignment(""), "True Neutral");
        assert_eq!(normalize_alignment("Chaotic Stupid"), "True Neutral");
    }

    #[test]
    fn parses_plain_and_fenced_json_and_tolerates_missing_trait_fields() {
        let plain = r#"{"name":"Vess","alignment":"chaotic good","personalityTraits":"a","ideals":"b","bonds":"c","flaws":"d","backstory":"e"}"#;
        let g = parse_reply(plain).unwrap();
        assert_eq!((g.personality_traits.as_str(), g.backstory.as_str()), ("a", "e"));
        assert_eq!((g.name.as_str(), g.alignment.as_str()), ("Vess", "Chaotic Good"));

        let fenced = "Here you go:\n```json\n{\"backstory\":\"only this\"}\n```\nHope that helps!";
        let g2 = parse_reply(fenced).unwrap();
        assert_eq!(g2.backstory, "only this");
        assert_eq!(g2.ideals, "", "a missing trait is blank, not a failure");
    }

    /// The one refusal. Everything else the player can fix by typing; a missing backstory is the
    /// thing they pressed the button for.
    #[test]
    fn a_reply_with_no_backstory_is_an_error_not_an_empty_background() {
        assert!(parse_reply(r#"{"ideals":"be good"}"#).is_err());
        assert!(parse_reply("I'd rather not").is_err());
    }
}
