# Business mode

Business mode gives one business its own slice of Noctis: its Vault notes, reminders, to-dos and
notes, in its own colours. It is off unless `NOCTIS_BUSINESS_DIR` names a folder holding a
`business.json`. Keep that folder outside this repo: it is the business's own.

```json
{
  "name": "Example Joinery",
  "vaultTag": "example-joinery",
  "brand": {
    "colors": { "background": "#101820", "surface": "#1b2633", "text": "#f4efe6", "accent": "#b08d57" },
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
