import { server } from "./index";
import { mediaServer } from "./media";
const media = process.env.BILI_MEDIA === "1";
const app = media ? mediaServer() : server();
app.listen(
  process.argv[2] === "--smoke" ? 0 : media ? 18086 : 18085,
  "127.0.0.1",
  () => {
    const addr = app.address();
    if (addr && typeof addr === "object") console.log(addr.port);
  },
);
