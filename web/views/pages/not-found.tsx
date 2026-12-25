import { ConsentArt } from "../consent-art";
export function NotFound() {
  return (
    <div class="lost">
      <ConsentArt />
      <h1>404 · 这条线没接上</h1>
      <a class="primary" href="/">
        返回首页
      </a>
      <a class="plain" href="/servers">
        浏览服务目录
      </a>
    </div>
  );
}
