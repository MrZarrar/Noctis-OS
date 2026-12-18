/**
 * Whether a step on the desktop could cost the owner something: money, a deletion, a command, a
 * message, a move or an agreement. Local facts only: the control's own name, the app in front and
 * the key. Ported from Opensky (saadkamal/opensky@4c1b65e, MIT): app/controls/cost.js, with the
 * word lists unchanged. A model cannot remove a question, only Noctis's approval answers it.
 */

export type Cost = "pay" | "delete" | "run" | "send" | "move" | "agree";
export type CostStep =
  | { action: "click" | "double_click"; name?: string | undefined }
  | { action: "press"; keys: string }
  | { action: "type"; text: string };

const ORDER: Cost[] = ["pay", "delete", "run", "send", "move", "agree"];

// Words on buttons. Latin words need a boundary, so "Bookmarks" isn't "Book".
// Scripts without spaces match anywhere in the name.
const latin: Record<string, string[]> = {
  pay: [
    "pay(?:ment)?",
    "buy",
    "purchase",
    "check ?out",
    "subscribe",
    "donate",
    "transfer",
    "withdraw",
    "bid",
    "book(?: (?:now|it|this|room|flight|ticket|table).*)?",
    "reserve",
    "order(?: now)?$",
    "(?:place|complete|submit|confirm) (?:your |my |the )?(?:order|booking|payment|purchase)",
    "pagar",
    "comprar",
    "payer",
    "acheter",
    "commander",
    "bezahlen",
    "kaufen",
    "kostenpflichtig",
    "paga",
    "acquista",
    "betalen",
    "kopen",
    "оплатить",
    "купить",
    "zapłać",
    "kup",
  ],
  delete: [
    "delete",
    "remove",
    "erase",
    "trash",
    "discard",
    "uninstall",
    "wipe",
    "destroy",
    "don[’']?t save",
    "clear (?:all|history|data)",
    "empty (?:trash|bin|recycle bin)",
    "(?:close|deactivate) account",
    "reset (?:all|everything|settings|device|this pc)",
    "format (?:disk|drive|card)",
    "eliminar",
    "borrar",
    "supprimer",
    "effacer",
    "löschen",
    "entfernen",
    "excluir",
    "apagar",
    "elimina",
    "verwijderen",
    "удалить",
    "usuń",
  ],
  send: [
    "send",
    "post",
    "publish",
    "share",
    "submit",
    "tweet",
    "invite",
    "enviar",
    "publicar",
    "compartir",
    "compartilhar",
    "envoyer",
    "publier",
    "partager",
    "senden",
    "veröffentlichen",
    "teilen",
    "invia",
    "pubblica",
    "condividi",
    "verzenden",
    "delen",
    "отправить",
    "опубликовать",
    "wyślij",
  ],
  move: ["move", "rename", "new folder with selection", "replace"],
  agree: [
    "allow",
    "authori[sz]e",
    "approve",
    "grant",
    "install",
    "sign(?: (?:now|here|document))?$",
    "deploy",
    "merge",
    "i agree",
  ],
};
const unspaced: Record<string, RegExp> = {
  pay: /支付|付款|购买|購買|下单|下單|订购|訂購|結帳|结账|結賬|購入|注文|支払|予約する|결제|구매|주문|지불|ادفع|شراء|دفع|भुगतान|खरीद/u,
  delete: /删除|刪除|移除|清空|卸载|解除安裝|削除|消去|ゴミ箱|삭제|제거|비우기|حذف|हटाएं|मिटाएं/u,
  send: /发送|發送|傳送|发布|發佈|發布|分享|提交|送信|投稿|共有|公開|보내기|전송|게시|공유|제출|إرسال|نشر|مشاركة|भेजें|साझा/u,
  move: /移动|移動|重命名|重新命名|名前を変更|이동|이름 변경/u,
  agree: /授权|授權|允许|允許|批准|安装|安裝|許可|承認|インストール|허용|승인|설치/u,
};
const patterns = Object.entries(latin).map(
  ([kind, list]) =>
    [
      kind as Cost,
      new RegExp(
        String.raw`(?<![\p{L}\p{N}])(?:` + list.join("|") + String.raw`)(?![\p{L}\p{N}])`,
        "iu",
      ),
    ] as const,
);
// These look expensive but only open a page or sort a list.
const harmless =
  /^(?:orders|order (?:by|history)|posts$|bookings$|payments?$|shared|move (?:up|down))/i;

export function named(name: string | undefined): Cost | undefined {
  if (!name || harmless.test(name)) return undefined;
  for (const [kind, pattern] of patterns)
    if (pattern.test(name) || unspaced[kind]?.test(name)) return kind;
  return undefined;
}

// Windows program names where typing runs commands: Opensky's terminals, plus script hosts.
export const TERMINALS =
  /^(?:cmd|powershell|powershell_ise|pwsh|conhost|wsl|bash|putty|mintty|openconsole|windowsterminal|wt|alacritty|wezterm-gui|hyper|tabby|warp|git-bash|python|pythonw|node|regedit|mmc)(?:\.exe)?$/i;
// The Start menu search, where Enter launches whatever was typed.
const LAUNCHERS = /^(?:searchhost|searchapp|startmenuexperiencehost)(?:\.exe)?$/i;
const MESSENGERS =
  /whatsapp|telegram|signal|slack|discord|teams|messenger|wechat|line\b|kakao|viber|skype|zoom|lark|feishu|dingtalk/i;
const MAIL = /outlook|thunderbird|olk(?:\.exe)?$|hxoutlook/i;
const FILES = /^explorer(?:\.exe)?$/i;

// Return presses whatever is focused, so it needs to know where.
function submits(app: string): Cost | undefined {
  // Explorer's address bar and the Run box (also explorer.exe) run whatever was typed.
  if (TERMINALS.test(app) || LAUNCHERS.test(app) || FILES.test(app)) return "run";
  if (MESSENGERS.test(app) || MAIL.test(app)) return "send";
  return undefined;
}

// ponytail: Opensky also asks about chords it does not recognise; Noctis lets them run.
function key(chord: string, app: string): Cost | undefined {
  if (chord === "enter" || chord === "space") return submits(app);
  if (chord === "shift+enter") return undefined;
  if (chord === "win+r") return "run";
  if (/\+enter$/.test(chord)) return "send";
  if (/(?:^|\+)(?:delete|backspace)$/.test(chord)) {
    if (chord === "backspace") return undefined;
    if (chord === "delete" && !FILES.test(app)) return undefined;
    return "delete";
  }
  if (MAIL.test(app) && chord === "ctrl+shift+d") return "send";
  return undefined;
}

/** Why this step could cost something, or undefined if it couldn't. `app` is the program in front. */
export function cost(step: CostStep, app: string): Cost | undefined {
  const found: Cost[] = [];
  // Anything typed into a terminal is a command no command check ever saw.
  if ((step.action === "type" || step.action === "press") && TERMINALS.test(app)) found.push("run");
  if (step.action === "click" || step.action === "double_click") {
    const kind = named(step.name);
    if (kind) found.push(kind);
  }
  if (step.action === "press") {
    const kind = key(step.keys, app);
    if (kind) found.push(kind);
  }
  if (step.action === "type" && /[\r\n]/.test(step.text)) {
    const kind = submits(app);
    if (kind) found.push(kind);
  }
  return ORDER.find((kind) => found.includes(kind));
}
