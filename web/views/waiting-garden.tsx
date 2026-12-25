const side = (sign: number) => (
  <>
    <g transform={`scale(${sign} 1)`}>
      <path
        d="M57 18L108 7M55 25L113 27M55 32L100 46"
        fill="none"
        stroke="#191a18"
        stroke-width="2.6"
      />
      <path
        d="M57 18L85 12M55 25L86 26M55 32L81 40"
        fill="none"
        stroke="#fffbed"
        stroke-width="2.25"
      />
      {Array.from({ length: 6 }, (_, i) => (
        <path d={`M${49 + i * 3} ${-49 + i}l${3 - i} -8l${-1 + i} 9`} />
      ))}
      <path
        d="M54-22l3 6m0-4 3 6m0-4 3 6m0-4 3 6m0-4 3 6m0-4 3 6"
        stroke="#919082"
        fill="none"
      />
      <path
        class="closed"
        d="M17 4q16-21 31 0"
        stroke="#fffbed"
        stroke-width="4"
      />
    </g>
    <g class="eyes" transform={`translate(${sign * 33} 0)`}>
      <ellipse rx="22.5" ry="29" fill="#fffbed" />
      <g class="pupil">
        <ellipse cx="1" cy="-3.5" rx="11.8" ry="21" />
        <circle cx="-3" cy="-14" r="3.6" fill="#fffbed" />
      </g>
    </g>
  </>
);

// The first frame and the interactive garden share the same cat, including its tail plug.
export const WaitingGarden = ({
  interactive = false,
}: {
  interactive?: boolean;
}) => (
  <>
    <g
      id={interactive ? "waiting" : undefined}
      transform={interactive ? "translate(550 432)" : "translate(230 432)"}
      fill="#191a18"
      aria-hidden="true"
    >
      <path d="M-225 0Q-30-3 225 0Q20 4-225 0M-205 6l48-1-12 2ZM115 5l61 1-39 1Z" />
      <ellipse cy="3" rx="105" ry="3.4" />
      <path
        d="M-165 0q-16-26-36-23 18 4 36 23q0-36 16-46-2 29-16 46m-11 0q-32-2-35-13 19-2 35 13M174 0q5-30 29-33-10 23-29 33Q167-8 166-23q12 10 8 23"
        fill="#26734b"
      />
      <path
        d="M-164 0q0-23 26-28-5 17-26 28M182 0q12-16 31-12-7 9-31 12"
        fill="#99bb50"
      />
      <path
        d="M-136-225q2 16 15 18-13 1-15 18-2-17-15-18 13-2 15-18"
        fill="#ffcf20"
      />
      <path
        d="M121-273q2 15 13 16-11 2-13 16-2-14-13-16 11-1 13-16"
        fill="#294de4"
      />
      <path d="M-58-314l3 9 8 2-8 2-3 10-2-10-9-2 9-2Z" />
      <circle cx="-163" cy="-169" r="3" />
      <circle cx="149" cy="-223" r="3.5" fill="#ff5935" />
    </g>
    <g
      class="cat"
      role={interactive ? "button" : undefined}
      aria-label={interactive ? "摸摸黑猫" : undefined}
      transform={interactive ? "translate(550 432)" : "translate(230 432)"}
      fill="#191a18"
    >
      <g class="tail">
        <path
          d="M47-13C132 2 145-64 119-72C91-81 89-25 122-40C156-56 159-89 140-112"
          stroke="#191a18"
          stroke-width="12"
          fill="none"
        />
        <g transform="translate(141 -111) rotate(-20) scale(1.04)">
          <g id="plug" stroke="#191a18" fill="none">
            <path d="M-6-23v-12M6-23v-12" stroke-width="4.5" />
            <path
              d="M-3 1v-6Q-13-5-13-15v-10h26v10Q13-5 3-5v6Z"
              fill="#294de4"
              stroke-width="3.4"
            />
            <path d="M-14-25h28" stroke-width="5" />
            <path d="M-7-18h13M-6-14h9" stroke="#fffbed" stroke-width="1.7" />
          </g>
        </g>
      </g>
      <path d="M-61-2C-93-7-77-64-56-70L-40-131H39L53-69C86-62 87-9 61-4Q8 5-61-2Z" />
      <path d="M-69-2Q-75-20-55-21L-24-19H51Q77-20 68-1Q6 8-69-2" />
      <path
        d="M-48-20Q-41-39-59-45M-47-16Q-55-12-51-5M-58-14Q-64-11-61-6M50-21Q45-36 59-43M52-15Q46-11 49-5M62-15Q57-12 59-6M-28-47L-25-20Q-39-19-34-4M-22-16Q-28-12-25-5M-14-15Q-19-10-16-5M0-4L1-53M29-48L25-20Q40-20 36-4M23-15Q17-11 20-4M13-14Q9-10 11-4"
        fill="none"
        stroke="#fffbed"
        stroke-width="2.2"
      />
      {Array.from({ length: 7 }, (_, i) => (
        <path
          d={`M${-61 - i * 1.7} ${-53 + 3 * i}l4 -6M${41 - i * 2} ${-75 + i * 3}l3 -5`}
          stroke="#a4a48f"
          stroke-width=".85"
        />
      ))}
      <g id="chest">
        <path d="M-50-108Q-4-87 51-107L48-93Q-4-71-48-94Z" fill="#ff5935" />
        <g class="bell">
          <circle cy="-82" r="13" fill="#ffcf20" />
          <path
            d="M-11-83Q0-87 11-83M0-84v7"
            stroke="#191a18"
            stroke-width="1.8"
            fill="none"
          />
          <circle cy="-77" r="3" />
          <circle cx="-5" cy="-89" r="2" fill="#fffbed" />
        </g>
        {interactive && (
          <g id="lock">
            <path
              d="M-9-82v-6a9 9 0 0 1 18 0v6"
              fill="none"
              stroke="#ffcf20"
              stroke-width="5"
            />
            <rect
              x="-16"
              y="-83"
              width="32"
              height="24"
              rx="5"
              fill="#ffcf20"
            />
            <circle cy="-74" r="4" />
            <path d="M0-74v8" stroke="#191a18" stroke-width="3" />
          </g>
        )}
      </g>
      <g class="portrait" transform="translate(0 -157) rotate(-5)">
        <g class="head">
          <path d="M-80-19Q-77-64-67-87Q-65-93-59-89L-21-61Q2-66 27-59L66-85Q73-90 74-82L81-22C106 48 61 64 1 64C-60 64-105 45-80-19Z" />
          <path d="M-68-46L-63-75L-43-55ZM47-54L66-71L69-43Z" fill="#ff9068" />
          {side(-1)}
          {side(1)}
          <path d="M-8 22Q0 20 8 22L0 29Z" fill="#ff91b9" />
          <path
            d="M-16 32Q-9 41 0 29Q7 41 16 32"
            stroke="#fffbed"
            stroke-width="2.8"
            fill="none"
          />
        </g>
      </g>
      <g transform="translate(80 -254)">
        <path
          class="heart"
          d="M0 9C-30-5-7-22 0-10C9-24 28-4 0 9"
          fill="#d64170"
        />
      </g>
    </g>
  </>
);
