import { setup, picker } from "../components";
import { I } from "../shell";
export function account() {
  return `<div class="wrap inner" id="account">加载中…</div><template id="sticker"><div class="sticker c0">${I("key", 29)}</div></template><template id="editor">${setup()}${picker()}</template>`;
}
