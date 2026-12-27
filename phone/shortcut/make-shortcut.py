#!/usr/bin/env python3
"""Build the "Read with Niv" Share-menu shortcut and sign it.

Share Sheet (URLs / Safari pages) -> URL Encode -> Text "<site>/read?url=<encoded>" -> Open URLs.
Usage: python3 phone/shortcut/make-shortcut.py [https://niv-read.workpages.workers.dev]
Writes phone/shortcut/Read-with-Niv.unsigned.shortcut, then runs
`shortcuts sign --mode anyone` into phone/public/Read-with-Niv.shortcut.
"""
import plistlib, subprocess, sys, uuid
from pathlib import Path

SITE = (sys.argv[1] if len(sys.argv) > 1 else "https://niv-read.workpages.workers.dev").rstrip("/")
HERE = Path(__file__).resolve().parent
UNSIGNED = HERE / "Read-with-Niv.unsigned.shortcut"
SIGNED = HERE.parent / "public" / "Read-with-Niv.shortcut"

encode_uuid = str(uuid.uuid4()).upper()
text_uuid = str(uuid.uuid4()).upper()
prefix = f"{SITE}/read?url="
OBJ = "\ufffc"  # placeholder where a variable goes

actions = [
    {
        "WFWorkflowActionIdentifier": "is.workflow.actions.urlencode",
        "WFWorkflowActionParameters": {
            "UUID": encode_uuid,
            "WFEncodeMode": "Encode",
            "WFInput": {
                "Value": {"Type": "ExtensionInput"},
                "WFSerializationType": "WFTextTokenAttachment",
            },
        },
    },
    {
        "WFWorkflowActionIdentifier": "is.workflow.actions.gettext",
        "WFWorkflowActionParameters": {
            "UUID": text_uuid,
            "WFTextActionText": {
                "Value": {
                    "string": prefix + OBJ,
                    "attachmentsByRange": {
                        f"{{{len(prefix.encode('utf-16-le')) // 2}, 1}}": {
                            "OutputName": "URL Encoded Text",
                            "OutputUUID": encode_uuid,
                            "Type": "ActionOutput",
                        }
                    },
                },
                "WFSerializationType": "WFTextTokenString",
            },
        },
    },
    {
        "WFWorkflowActionIdentifier": "is.workflow.actions.openurl",
        "WFWorkflowActionParameters": {
            "WFInput": {
                "Value": {"OutputName": "Text", "OutputUUID": text_uuid, "Type": "ActionOutput"},
                "WFSerializationType": "WFTextTokenAttachment",
            },
        },
    },
]

workflow = {
    "WFWorkflowClientVersion": "2607.0.2",
    "WFWorkflowMinimumClientVersion": 900,
    "WFWorkflowMinimumClientVersionString": "900",
    "WFWorkflowName": "Read with Niv",
    "WFWorkflowIcon": {"WFWorkflowIconGlyphNumber": 59511, "WFWorkflowIconStartColor": 255},
    "WFWorkflowImportQuestions": [],
    "WFWorkflowTypes": ["ActionExtension"],
    "WFWorkflowInputContentItemClasses": ["WFURLContentItem", "WFSafariWebPageContentItem"],
    "WFWorkflowOutputContentItemClasses": [],
    "WFWorkflowHasShortcutInputVariables": True,
    "WFWorkflowActions": actions,
}

with open(UNSIGNED, "wb") as f:
    plistlib.dump(workflow, f, fmt=plistlib.FMT_BINARY)
print("wrote", UNSIGNED.name)
result = subprocess.run(["shortcuts", "sign", "--mode", "anyone", "--input", str(UNSIGNED), "--output", str(SIGNED)],
                        capture_output=True, text=True)
print("sign exit", result.returncode, (result.stderr or result.stdout).strip()[:500])
sys.exit(result.returncode)
