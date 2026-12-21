export const limiterFixture = {
  idFromName: (name: string) => name,
  get: () => ({ fetch: async () => Response.json(0) }),
};
