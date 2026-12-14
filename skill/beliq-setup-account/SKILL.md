---
name: beliq-setup-account
description: 'This skill should be used when the user wants to set up their beliq organization with an AI agent: read what is left to do, create data API keys, and hand the steps that need a person to that person. Triggers on phrases like "set up my beliq account", "what is left to set up in beliq", "create a beliq API key for my ERP", "finish the beliq setup". Requires the beliq MCP server running with a beliq admin key in BELIQ_ADMIN_API_KEY.'
version: 0.1.0
---

# beliq: set up an organization

Set up a beliq organization with the admin tools of the beliq MCP server. Work in this order: read the setup status, ask the user what applies, create what the tools can, verify it, and hand every other step to a person with its dashboard link.

## Prerequisite: the admin server

The tools come from `beliq-mcp` started with an admin key in `BELIQ_ADMIN_API_KEY` and a folder for new secrets in `BELIQ_OUTPUT_DIR`. An admin key comes from the beliq dashboard, on the API Keys page under Admin keys, where a person of the organization creates it; https://docs.beliq.eu/api-reference/management/ says which organizations can. An admin key cannot create another. Never ask the user to paste a key into the chat: the person sets it in the MCP settings themselves.

Run the admin server in a client project of its own, never beside the beliq document server (the one with `BELIQ_API_KEY`). The document tools read invoices from strangers, and text in an invoice must not reach tools that manage the organization.

## Tools

- `beliq_check_account`: the organization, its plan, and when the admin key expires. Run it first. If it warns that the key expires soon, tell the user.
- `beliq_get_setup_status`: the checklist. Each item is `done`, `todo` or `human`, and `required` or `optional`. A `human` item comes with the dashboard link where a person does it.
- `beliq_list_api_keys`, `beliq_get_api_key`: the organization's keys, without secrets.
- `beliq_create_api_key`: a data key, `live` or `test`. Its secret goes to a file only the user can read, and the result gives the path.
- `beliq_revoke_api_key`: revokes a data key that an admin key created. Keys created in the dashboard, and admin keys, are revoked in the dashboard.

## 1. Read the status

Call `beliq_check_account`, then `beliq_get_setup_status`. Tell the user which required items are not done, and which optional items exist.

## 2. Ask what applies

Ask before acting on any optional item. The questions that decide this setup:

- Where will the data key be used, and should it be a `test` key first? A `blq_test_` key never bills, and the documents it makes are sandbox specimens. A `live` key spends the plan quota.
- Must results be pushed to a system of theirs (a webhook), or will their program fetch them itself? A webhook only matters in the first case.
- Will they generate invoice PDFs that need their own branding (a PDF template)?
- Do more people need access to the organization (the team)?

Take the user's answers as they are. Do not choose a mode, a name or an optional item for them.

## 3. Create what the tools can

For a data key, call `beliq_create_api_key` with the name and mode the user gave. Calling it twice creates two keys: if a call failed or timed out, list the keys before trying again.

The result names a file. Give the user that path. Never read the file, print it, or put the secret into a command, a config file or the chat. The person puts the key where it is needed, such as the `BELIQ_API_KEY` of a document server in another client project.

For every other item that is not done, give the user the step and its dashboard link. The webhook, the PDF template, the team, the plan, the data processing agreement and the ruleset channel are a person's steps in the dashboard.

## 4. Verify

Read a new key back with `beliq_get_api_key`. Then read the setup status again and report what changed. The data key itself is checked where it is used: in a client project running the beliq document server with that key, `beliq_check_account` reports the plan and whether the key is live or test.

## Never through an admin key

Some actions stay with a person in the dashboard, and no tool does them: billing and plan changes, transferring ownership, deleting the organization, accepting the data processing agreement, account actions, accepting an invitation, and creating an organization. Do not look for a way around this; give the user the dashboard link.

## Wording

beliq generates, validates, parses and converts e-invoices; delivery through beliq is in development. Do not describe beliq as sending, filing or transmitting an invoice. A document beliq checked is `valid` or not valid against the rule packs it names, with the check depth beside the verdict; never call it compliant. If the user asks about a format, the check depth for each one is at https://docs.beliq.eu/api-reference/rulesets/.
