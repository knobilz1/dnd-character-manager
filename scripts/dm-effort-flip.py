"""Does the app's low->medium effort flip every 8 turns invalidate the prompt cache?

dm-token-burn.py passed NO --effort flag at all, so the 5-8 turn miss cadence it
measured says nothing about the flip the real app does (DMConsolePage.tsx:2514,
PLAN_CHECK_INTERVAL = 8). This isolates it.

Not a 40-turn A/B: run-to-run cache noise is ~39% (see memory/dm_token_burn),
so an aggregate can't resolve this. Per-turn cache_creation at the boundary is
deterministic instead. 6 turns, flip on turn 4 only. If effort invalidates, turn
4 rewrites the whole standing block and turn 5 (back to low) rewrites it again.
"""
import json, subprocess, shutil, os, sys

SRC = r"C:\Users\nabil\AppData\Roaming\com.nabil.dndsheet\campaigns\curse-of-strahd"
W = r"C:\Users\nabil\AppData\Local\Temp\claude\effortflip"

LINES = [
    'We push through the gates into the village. I call out - anyone still alive?',
    'I keep my bow ready and watch the treeline behind us.',
    'I knock on the door of the nearest house that still has a roof.',
    'I ask about the castle on the mountain. Who lives up there?',
    'I look for somewhere we can get out of this fog for the night.',
    'I want to buy supplies - rope, torches, whatever they will part with.',
]
FLIP_TURN = 4  # the only turn that gets --effort medium

PARTY = ("Party status:\n"
         "- Thorin (Level 3 Dwarf Fighter) - HP 24/28, no conditions\n"
         "- Sera (Level 3 Half-Elf Ranger) - HP 22/22, no conditions\n\n")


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


shutil.rmtree(W, ignore_errors=True)
shutil.copytree(SRC, W)
print(f"copied -> {W}\n")
print(" turn | effort | prompt |   read |  write |  out |     $")

sid, rows = None, []
for i, line in enumerate(LINES, 1):
    effort = "medium" if i == FLIP_TURN else "low"
    d = run(PARTY + line, sid, effort)
    if not d:
        sys.exit(1)
    sid = d.get("session_id", sid)
    u = d["usage"]
    prompt = u["cache_read_input_tokens"] + u["cache_creation_input_tokens"] + u["input_tokens"]
    r = dict(turn=i, effort=effort, prompt=prompt, read=u["cache_read_input_tokens"],
             write=u["cache_creation_input_tokens"], out=u["output_tokens"],
             cost=d.get("total_cost_usd", 0))
    rows.append(r)
    print(f" {i:>4} | {effort:>6} | {prompt:>6,} | {r['read']:>6,} | {r['write']:>6,} | {r['out']:>4,} | {r['cost']:.3f}")

json.dump(rows, open(os.path.join(W, "_effortflip.json"), "w"), indent=1)
print(f"\ntotal ${sum(r['cost'] for r in rows):.2f}")
print("\nVERDICT: turn 1 writes the block (cold). If the flip invalidates,")
print(f"turn {FLIP_TURN} and turn {FLIP_TURN+1} show large writes and small reads too.")
print("If turns 2-6 all show a big read and a small write, the flip is free.")
