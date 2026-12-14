# Business mode

Business mode gives one business its own slice of Noctis: its Vault notes, reminders, to-dos and
notes, in its own colours. It is off unless `NOCTIS_BUSINESS_DIR` names a folder holding a
`business.json`. Keep that folder outside this repo: it is the business's own.

```json
{
  "name": "Example Joinery",
  "vaultTag": "example-joinery",
  "brand": {
    "colors": {
      "background": "#101820",
      "surface": "#1b2633",
      "text": "#f4efe6",
      "accent": "#b08d57"
    },
    "logo": "brand/logo.svg"
  }
}
```

- `vaultTag` is the frontmatter tag that puts a MindVault note in the business slice: lower case,
  digits and hyphens.
- `logo` is an svg, png or webp inside the folder. Anything outside it is refused.
- A `business.json` that is present but invalid stops the core at start, as a bad Vault root does.

Personal mode shows everything, business included. Business mode shows the business only.

Routes: `GET /business` (name, tag and colours, never a path; 404 when off) and
`GET /business/logo`. Lists take `scope=business`.

Folders: `workspaceGrantId` names the shared folder role sessions work in, and `folders` lists the grant ids of
any other shared folders that belong to the business, such as its repos. In business mode the conversation list
shows conversations that carry a role or run in one of these folders, and the folder picker offers only these.

## Working from Home

Select a stage or outstanding balance to open the matching jobs. Open a job to edit quote lines,
customer agreement terms and visits. Add subcontractors on Home. Select one on a trade cost to
prepare a separate draft work order showing only that subcontractor's total. Review the scope and
terms before use. Planned job costs stay separate from actual money paid in Books.

Record each receipt on the job in pounds. The API takes integer pence. A part payment creates
one income entry and locks the invoice number and total. Moving to Paid records all remaining
money as received. Use it only after settlement. Books tracks cash movements and exports CSV.

For a planned limited company, add `"company": {"status":"pending"}` to the private business.json.
After registration, set status to `registered` and supply legalName, number, jurisdiction and office
in that object. Restart the core to load a changed profile. With a company profile the built-in PDF
layouts show the current company details or a pending registration notice. Keep copies of issued
documents as the PDF links regenerate from current records.

## Office

An optional private `office.json` beside `business.json` supplies static Three.js models. The
authenticated `GET /business/office` route returns geometry for current employees only. Keep
the key equal to the role id and the name equal to the configured character name. Missing,
invalid or outdated figures fall back to the standard desk figure.

```json
{
  "manager": {
    "name": "Example Hero",
    "parts": [["orb", "#dd9955", 0, 0, 0, 1, 1, 1, 0, 0, 0]]
  }
}
```

Each part has a shape, hex colour, XYZ position relative to eye level, XYZ size and XYZ rotation
in radians. Positive Z faces the desk. Use orb, box, block (rounded), tube, cone or ring. Limit
each figure to 320 parts and the file to 1 MB. Refresh the page to reload the artwork.

Put private speaking guidance in each role's skill. Jarvis can use `business_role` and
`business_role_report` with a role id or an unambiguous employee name. These are read-only.
Starting a separate session still needs a role id. Character instructions apply only to the
owner's conversation. Keep even draft customer material in the business voice.

Select a desk or use the keyboard-accessible roster. Status report starts a role conversation on
the selected Codex model. Give to Jarvis queues a business to-do. A direct request in Jarvis can
use `business_role_report` without starting a session. The brief includes lead counts, up to 20
matching tasks and five recent role previews from the available lists. Previews can include
requests and partial replies. Finance roles also receive month-to-date cash totals.
