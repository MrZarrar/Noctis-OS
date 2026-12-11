import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";

import { VaultNote } from "./Vault.js";
import { attachRefusal, splitAttachments } from "./VaultAttachments.js";

const TEXT = "Works at Acme.\n\n<!-- noctis:facts -->\n- ![[attachments/Dad CV.pdf]]\n- ![[attachments/photo.png]]\n- Likes tea\n<!-- /noctis:facts -->";

it("pulls attachment embeds out of the note text and keeps the rest", () => {
  const { text, files } = splitAttachments(TEXT);

  expect(files).toEqual(["attachments/Dad CV.pdf", "attachments/photo.png"]);
  expect(text).not.toContain("![[");
  expect(text).toContain("Likes tea");
  expect(text).toContain("Works at Acme.");
});

it("leaves a note with no attachments alone", () => {
  expect(splitAttachments("Just words")).toEqual({ text: "Just words", files: [] });
});

it("names the reason a file was not attached", () => {
  expect(attachRefusal("writes_disabled")).toContain("off");
  expect(attachRefusal("path_not_allowed")).toContain("people");
  expect(attachRefusal("already_known")).toContain("already");
  expect(attachRefusal("whatever")).toContain("whatever");
});

it("lists attached files on the note with links the core serves, and offers an attach control", () => {
  const markup = renderToStaticMarkup(
    createElement(VaultNote, {
      name: "Alex",
      state: { kind: "note", path: "people/alex.md", text: TEXT },
      fileUrl: (path: string) => `/core/vault/files/${path}`,
      onAttach: () => undefined,
    }),
  );

  expect(markup).toContain("Dad CV.pdf");
  expect(markup).toContain("/core/vault/files/attachments/Dad%20CV.pdf");
  expect(markup).toContain('<img');
  expect(markup).toContain('type="file"');
  expect(markup).not.toContain("![[");
});

it("shows no attach control when the client cannot upload", () => {
  const markup = renderToStaticMarkup(
    createElement(VaultNote, {
      name: "Alex",
      state: { kind: "note", path: "people/alex.md", text: "plain" },
    }),
  );

  expect(markup).not.toContain('type="file"');
});
