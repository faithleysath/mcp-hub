import { close, setup, picker } from "../components";
import { I } from "../shell";
export function account() {
  return `<div class="wrap inner" id="account">加载中…</div><template id="sticker"><div class="sticker c0">${I("key", 29)}</div></template><template id="editor"><dialog aria-label="接入端点"><div class="row spread"><h2>接入端点</h2>${close}</div>${setup()}</dialog>${picker()}</template>`;
}
