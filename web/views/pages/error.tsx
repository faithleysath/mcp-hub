import { WaitingGarden } from "../waiting-garden";
import { Document } from "../document";
import type { AssetUrl } from "../../content/portal";

export function AuthError({
  url,
  unavailable,
  upstream,
}: {
  url: AssetUrl;
  unavailable: boolean;
  upstream?: boolean;
}) {
  return (
    <Document url={url} title="这次没有接上 · 接线花园" scriptless>
      <main class="lost">
        <svg
          viewBox="-60 18 580 442"
          aria-hidden="true"
          stroke-linejoin="round"
          stroke-linecap="round"
        >
          <g
            transform="translate(230 432)"
            fill="none"
            stroke="#191a18"
            stroke-width="2.4"
          >
            <path d="M-224 0V-156a224 224 0 0 1 448 0V0M-215 0V-156a215 215 0 0 1 430 0V0" />
            {[-1, 1].map((side) => (
              <g transform={`scale(${side} 1)`}>
                <path d="M224-158h60M224-30h60M242 0v-180m26 180v-180" />
                <path
                  fill="#191a18"
                  d="M238-180l4-13 4 13-4 5ZM264-180l4-13 4 13-4 5Z"
                />
              </g>
            ))}
          </g>
          <WaitingGarden />
        </svg>
        <h1>这次没有接上</h1>
        <p>
          {upstream
            ? "外部服务授权未完成或已过期，请返回服务目录重新连接。"
            : unavailable
              ? "连接暂时不可用，请稍后再试。"
              : "本次连接未完成，请重新发起。"}
        </p>
        <a class="primary" href={upstream ? "/servers" : "/account"}>
          {upstream ? "返回服务目录" : "返回我的空间"}
        </a>
      </main>
    </Document>
  );
}
