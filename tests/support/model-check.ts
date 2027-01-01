export function barrier() {
  function deferred() {
    let resolve!: () => void;
    const promise = new Promise<void>((finish) => {
      resolve = finish;
    });
    return { promise, resolve };
  }
  const entered = deferred(),
    release = deferred();
  return {
    entered: entered.promise,
    release: () => release.resolve(),
    wait: () => {
      entered.resolve();
      return release.promise;
    },
  };
}
function random(seed: number) {
  let state = seed >>> 0;
  return (size: number) => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return Math.floor((state * size) / 4294967296);
  };
}
async function minimize<A>(
  actions: A[],
  fails: (steps: A[]) => Promise<boolean>,
) {
  let result = actions;
  for (
    let width = Math.max(1, Math.floor(actions.length / 2));
    width;
    width = Math.floor(width / 2)
  ) {
    for (let i = 0; i + width <= result.length;) {
      const shorter = result.slice(0, i).concat(result.slice(i + width));
      if (shorter.length && (await fails(shorter))) {
        result = shorter;
        i = 0;
      } else i++;
    }
  }
  return result;
}
export async function modelCheck<A>(
  name: string,
  required: A[],
  generate: (pick: (size: number) => number) => A,
  setup: () => { step: (a: A) => Promise<void>; close: () => void },
  steps = 24,
) {
  const seeds =
    process.env.MODEL_SEED === undefined
      ? [17, 101, 2027, 65537]
      : [Number(process.env.MODEL_SEED)];
  async function run(actions: A[]) {
    const model = setup();
    try {
      for (const [index, action] of actions.entries()) {
        try {
          await model.step(action);
        } catch (error) {
          return { index, error };
        }
      }
    } finally {
      model.close();
    }
  }
  async function check(actions: A[], seed: number, phase: string) {
    const failure = await run(actions);
    if (!failure) return;
    const signature = (error: unknown) => String(error).split("\n")[0];
    const shortest = await minimize(
      actions.slice(0, failure.index + 1),
      async (input) => {
        const replay = await run(input);
        return !!replay && signature(replay.error) === signature(failure.error);
      },
    );
    throw new Error(
      `${phase} invariant: ${failure.error}\nminimal actions: ${JSON.stringify(shortest)}\nMODEL_SEED=${seed} npm test -- tests/unit/${name}.test.ts`,
      { cause: failure.error },
    );
  }
  await check(required, seeds[0]!, "required");
  for (const seed of seeds) {
    const pick = random(seed);
    await check(
      Array.from({ length: steps }, () => generate(pick)),
      seed,
      "random",
    );
  }
}
