"""What does the off-hot-path arc pass actually cost, and at which effort?

run_plan_check is session-less, so its effort can't invalidate the live session's
cache (that's the whole point). What is NOT obvious is whether it gets anything
back: prompt caching is content-prefix based, and a session-less call in the same
cwd shares the standing block (~28k of CLAUDE.md + @imports) with the live turns
but none of their history. So it may hit that shared prefix, or write its own.

Warms a live low-effort session, then fires the same session-less prompt at low
and at medium and reports each one's read/write. Also re-runs one live turn after
both, to confirm neither disturbed the live chain.
"""
import json, subprocess, shutil, os

SRC = r"C:\Users\nabil\AppData\Roaming\com.nabil.dndsheet\campaigns\curse-of-strahd"
W = r"C:\Users\nabil\AppData\Local\Temp\claude\plancheck"

LIVE = [
    'We push through the gates into the village. I call out - anyone still alive?',
    'I keep my bow ready and watch the treeline behind us.',
    'I knock on the door of the nearest house that still has a roof.',
    'I ask about the castle on the mountain. Who lives up there?',
]
PARTY = ("Party status:\n"
         "- Thorin (Level 3 Dwarf Fighter) - HP 24/28, no conditions\n"
         "- Sera (Level 3 Half-Elf Ranger) - HP 22/22, no conditions\n\n")

PLAN_CHECK = (
    "You are reviewing your own campaign against its arc plan. Your CLAUDE.md, memory, "
    "and the active chapter are already loaded - read them as the state of play.\n\n"
    "## Active module's arc plan\nThe party should reach the castle by chapter 3.\n\n"
    "Against that plan and where the story has actually got to, write the DM a short "
    "private note: what needs attention NOW in pacing, which NPCs or threads have gone "
    "quiet, and what to foreshadow next.\n\n"
    "Rules for your reply:\n"
    "- At most 6 short bullets, under 150 words total. Nothing else - no preamble, no "
    "sign-off, no dm-actions block.\n"
    "- It is a note TO the DM, not narration FOR the players. Never write dialogue or "
    "prose to be read aloud.\n"
    "- Only what is actionable in the next few scenes. Skip anything already on track."
)


def run(prompt, sid, effort):
    args = ["claude", "-p", "--output-format", "json", "--model", "sonnet",
            "--tools", "", "--effort", effort]
    if sid:
        args += ["--resume", sid]
    p = subprocess.run(args, input=prompt, capture_output=True, text=True,
                       encoding="utf-8", errors="replace", cwd=W, shell=True)
    try:
        return json.loads(p.stdout)
    except Exception:
        print("FAILED:", p.stdout[:300], p.stderr[:300]); return None


def show(label, d):
    u = d["usage"]
    prompt = u["cache_read_input_tokens"] + u["cache_creation_input_tokens"] + u["input_tokens"]
    print(f" {label:<26} | {prompt:>6,} | {u['cache_read_input_tokens']:>6,} | "
          f"{u['cache_creation_input_tokens']:>6,} | {u['output_tokens']:>4,} | {d.get('total_cost_usd',0):.3f}")
    return d.get("total_cost_usd", 0)


shutil.rmtree(W, ignore_errors=True)
shutil.copytree(SRC, W)
print(" what                       | prompt |   read |  write |  out |     $")

sid, total = None, 0.0
for i, line in enumerate(LIVE, 1):
    d = run(PARTY + line, sid, "low")
    if not d: raise SystemExit(1)
    sid = d.get("session_id", sid)
    total += show(f"live turn {i} (low)", d)

for effort in ("low", "medium"):
    d = run(PLAN_CHECK, None, effort)     # session-less: no --resume
    if not d: raise SystemExit(1)
    total += show(f"plan check ({effort}, no sid)", d)
    print(f"   -> {len(d.get('result','').split())} words back")

d = run(PARTY + 'I look for somewhere we can get out of this fog for the night.', sid, "low")
if d: total += show("live turn 5 (low, after)", d)
print(f"\ntotal ${total:.2f}")
print("live turn 5 must still show a large read / small write - if it doesn't,")
print("the session-less calls disturbed the live chain and the whole design is wrong.")
