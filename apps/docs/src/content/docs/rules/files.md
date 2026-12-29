---
title: Rule files
description: Save one rule as a file, add a rule from a file, and see what's in the file.
---

A rule file has one rule in it, so you can keep it or give it to someone else.

## Export a rule

1. Open the rule's **More** menu, in the editor or in the rules list, and choose **Export**.
2. If you like, write a line about what the rule does.
3. Choose **Download**. bkmrk names the file after the rule, ending in `.bkmrk-rule.json`.

The file includes the rule's name, your description, when the rule runs, whether it has network access, and its code. It doesn't include any of your bookmarks. If the rule runs on one of your tags, collections, or saved searches, the file leaves that out.

The code goes in as you wrote it. Check it for anything private, such as an API key, before you give the file to anyone.

## Add a rule from a file

1. In **Rules**, choose **New**, then **Open a rule file**, and pick the file.
2. bkmrk shows the rule's name and description, when it runs, and whether it asks for network access. Choose **Add rule**.

The rule opens in the editor, turned off and without network access, whatever the file says. Choose **Test** to see what it would change. Turn on **Network** or the **On** switch yourself if you want them.

A rule can change or remove any bookmark it runs on, and one with network access can send what it reads to any public address. Add rules only from people you trust, or read the code first.

## The file format

A rule file is JSON in UTF-8:

```json
{
  "format": "bkmrk-rule",
  "version": 1,
  "name": "Tag GitHub repositories",
  "description": "Tags bookmarks on GitHub “code”.",
  "api": 14,
  "trigger": { "type": "save" },
  "permissions": [],
  "code": "export default (bookmark) => {\n  if (bookmark.hostname === \"github.com\") return { addTags: [\"code\"] };\n};\n"
}
```

| Field | Required | What it is |
|---|---|---|
| `format` | Yes | `"bkmrk-rule"` |
| `version` | Yes | The version of this format, `1`. bkmrk refuses a file with a later version than it reads |
| `name` | Yes | The rule's name, 1 to 200 characters |
| `description` | No | What the rule does, in one line of at most 500 characters |
| `api` | Yes | The version of the [rule API](/rules/reference/) the rule was exported with. When it is later than yours, bkmrk says the rule may not work until you update |
| `trigger` | No | When the rule suggests it runs, on demand without it: `{ "type": "manual" }`, `{ "type": "save" }`, or `{ "type": "schedule", "everyMinutes": 1440 }` |
| `permissions` | No | What the rule asks for: `["network"]`, or `[]` |
| `code` | Yes | The rule's JavaScript, at most 100,000 characters |

`everyMinutes` is `60`, `360`, `1440`, or `10080`. bkmrk rounds any other whole number up to 527040 to the next longer of these, or to weekly. A schedule may add `"view"` with the bookmarks it runs on: `{ "type": "all" }`, `{ "type": "starred" }`, `{ "type": "unfiled" }`, or `{ "type": "archived" }`. Without it, the rule starts on **All**.

bkmrk ignores any other field. It refuses a file over 1 MB or with a value the table doesn't allow.
