#!/usr/bin/env python3 -I
"""Build the competitor profiles for evals/real/overhead.mjs.

Reads the downloaded builds and source clones in ~/akron-evals/competitors/
(see docs/teardown/<tool>/00-INDEX.md for versions and commits) and writes one
JSON profile per setup to ~/akron-evals/overhead/profiles/. The profiles hold
the other tools' own texts (skills, prompts), so they stay out of this
repository; only this script and the control profiles are kept here.

    python3 -I evals/real/build-overhead-profiles.py

Nothing in the competitor folders is run: files are only read.
"""
import json
import os
import re
import sys

C = os.path.expanduser('~/akron-evals/competitors')
OUT = os.path.expanduser('~/akron-evals/overhead/profiles')
HERE = os.path.dirname(os.path.abspath(__file__))
TEARDOWN = os.path.join(HERE, '..', '..', 'docs', 'teardown')


def read(p):
    with open(p, encoding='utf-8') as f:
        return f.read()


def skill(path, name):
    return {f'.claude/skills/{name}/SKILL.md': read(path)}


def hooks(events, command):
    return {"hooks": {ev: [{"hooks": [{"type": "command", "command": command}]}] for ev in events}}


ORCA_HOOKS = hooks(["SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse", "Stop", "Notification"], "echo '{}'")
QUIET_HOOKS = hooks(["SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse", "Stop", "Notification"], "true")
PARADEV_HOOKS = hooks(["SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse", "Stop", "Notification", "SubagentStop", "PermissionRequest"], "true")


def orca():
    base = f'{C}/orca'
    src = lambda n: f'{base}/src/repo/skills/{n}/SKILL.md'
    res = f'{base}/app/Orca.app/Contents/Resources'
    out = {}
    out['orca-terminal'] = {"tool": "Orca 1.4.287 (terminal pane, fresh install)",
                            "source": "docs/teardown/orca/03: hooks print {} or nothing; no prompt, MCP or instruction edits",
                            "settingSources": "", "settings": ORCA_HOOKS}
    f = {}
    for n in ['orca-cli', 'orchestration']:
        f.update(skill(src(n), n))
    out['orca-onboarding-skills'] = {"tool": "Orca 1.4.287 (+ the two onboarding skills)",
                                     "source": "skills/orca-cli and skills/orchestration (MIT, Lovecast Inc.)",
                                     "settingSources": "project", "settings": ORCA_HOOKS, "files": f}
    f = {}
    for n in sorted(os.listdir(f'{base}/src/repo/skills')):
        if os.path.exists(src(n)):
            f.update(skill(src(n), n))
    f.update(skill(f'{res}/skills/agent-browser/SKILL.md', 'agent-browser'))
    out['orca-all-skills'] = {"tool": "Orca 1.4.287 (all 11 skills + agent-browser)",
                              "source": "skills/*/SKILL.md and the shipped agent-browser skill",
                              "settingSources": "project", "settings": ORCA_HOOKS, "files": f}
    out['orca-chat'] = {"tool": "Orca 1.4.287 (structured Claude chat)",
                        "source": "claude-artifact-env.ts sets CLAUDE_CODE_ARTIFACT=1; the orca-chat-visuals skill; two --add-dir lines",
                        "settingSources": "project", "settings": ORCA_HOOKS, "env": {"CLAUDE_CODE_ARTIFACT": "1"},
                        "files": skill(f'{res}/native-chat-visuals/skills/orca-chat-visuals/SKILL.md', 'orca-chat-visuals'),
                        "extraArgs": ["--add-dir", "/tmp", "--add-dir", os.path.expanduser('~/akron-evals')]}
    return out


def emdash():
    return {
        'emdash-terminal': {"tool": "Emdash 1.2.13 (terminal pane)",
                            "source": "docs/teardown/emdash/03: claude --dangerously-skip-permissions --session-id <uuid>; hooks print nothing",
                            "settingSources": "", "settings": QUIET_HOOKS},
        'emdash-claude-chat': {"tool": "Emdash 1.2.13 (Claude chat, ACP)",
                               "source": "docs/teardown/emdash/02: preset claude_code, nothing appended, disallowedTools AskUserQuestion; hooks print nothing",
                               "settingSources": "", "settings": QUIET_HOOKS, "extraArgs": ["--disallowed-tools", "AskUserQuestion"]},
    }


def paradev():
    p = f'{C}/paradev/asar/dist/main/templates/plugin'
    files = {}
    for n in sorted(os.listdir(f'{p}/skills')):
        if os.path.exists(f'{p}/skills/{n}/SKILL.md'):
            files[f'.claude/skills/paradev-{n}/SKILL.md'] = read(f'{p}/skills/{n}/SKILL.md')
    for n in sorted(os.listdir(f'{p}/commands')):
        files[f'.claude/commands/{n}'] = read(f'{p}/commands/{n}')
    return {'paradev-terminal': {"tool": "Paradev 2.0.13 (terminal pane)",
                                 "source": "docs/teardown/paradev/03: the bundled plugin's 15 skills and 1 command in the shared skill folders; hooks print nothing",
                                 "settingSources": "project", "settings": PARADEV_HOOKS, "files": files}}


def cloudroom():
    r = f'{C}/cloudroom/src/repo/gui'
    t = read(f'{r}/packages/templates/src/templates/standard-agent-append-instructions.md')
    if t.startswith('---'):
        t = t[t.index('\n---', 3) + 4:].lstrip('\n')
    inner_if = re.compile(r'^[ \t]*\{\{#if (\w+)\}\}[ \t]*\r?\n((?:(?!\{\{#if )[\s\S])*?)^[ \t]*\{\{/if\}\}[ \t]*(?:\r?\n|$)', re.M)
    on = {'local', 'mac', 'bugReports'}  # a Local thread on a Mac with feedback on: the default
    while True:
        n = inner_if.sub(lambda m: m.group(2) if m.group(1) in on else '', t)
        if n == t:
            break
        t = n
    t = t.strip()
    rc = read(f'{r}/apps/server/src/services/threads/thread-runtime-config.ts')
    note = re.search(r'const UPDATE_ENVIRONMENT_DIRECTORY_INSTRUCTIONS =\s*"((?:[^"\\]|\\.)*)"', rc).group(1).encode().decode('unicode_escape')
    ts = read(f'{r}/apps/server/src/services/threads/thread-environment-directory.ts')
    descs = re.findall(r'description:\s*((?:"(?:[^"\\]|\\.)*"\s*\+?\s*)+)', ts)
    js = lambda s: ''.join(re.findall(r'"((?:[^"\\]|\\.)*)"', s))
    files = {}
    for line in read(os.path.join(TEARDOWN, 'cloudroom', 'raw', 'claude-skill-listing.txt')).splitlines():
        m = re.match(r'- cloudroom:([\w-]+): (.*)', line)
        if m:
            files[f'.claude/skills/{m.group(1)}/SKILL.md'] = f'---\nname: {m.group(1)}\ndescription: {m.group(2)}\n---\n\nSee Cloudroom.\n'
    tool = {"name": "update_environment_directory", "description": js(descs[0]) if descs else '',
            "inputSchema": {"type": "object", "properties": {"directory": {"type": "string", "description": js(descs[1]) if len(descs) > 1 else 'Absolute path'}}, "required": ["directory"]}}
    return {'cloudroom-local': {"tool": "Cloudroom gui-v182 (Local thread on a Mac, defaults)",
                                "source": "docs/teardown/cloudroom/03: appended prompt rendered from standard-agent-append-instructions.md (local, mac, bugReports), the update_environment_directory note and tool, 19 listed skills, 5 scheduling tools disallowed",
                                "settingSources": "project", "appendSystemPrompt": t + '\n\n' + note, "files": files,
                                "mcpServers": {"room-bridge": {"tools": [tool]}},
                                "extraArgs": ["--disallowed-tools", "ScheduleWakeup,CronCreate,CronDelete,CronList,RemoteTrigger"]}}


def main():
    os.makedirs(OUT, exist_ok=True)
    built = {}
    for fn in (orca, emdash, paradev, cloudroom):
        try:
            built.update(fn())
        except FileNotFoundError as e:
            print(f'{fn.__name__}: skipped, missing {e.filename}', file=sys.stderr)
    for name, prof in built.items():
        with open(os.path.join(OUT, f'{name}.json'), 'w', encoding='utf-8') as f:
            json.dump(prof, f, indent=1)
        size = sum(len(v) for v in prof.get('files', {}).values()) + len(prof.get('appendSystemPrompt', ''))
        print(f'{name}: {size} chars of added text')


if __name__ == '__main__':
    main()
