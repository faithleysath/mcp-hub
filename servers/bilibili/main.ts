import { server } from "./index";
const app = server();
app.listen(process.argv[2] === "--smoke" ? 0 : 18085, "127.0.0.1", () => {
  const addr = app.address();
  if (addr && typeof addr === "object") console.log(addr.port);
});
