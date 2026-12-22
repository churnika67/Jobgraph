import { createPubSub } from "graphql-yoga";

// Topic "applicationUpdated" is keyed by user id: publish("applicationUpdated", userId, payload).
export type PubSub = ReturnType<typeof makePubSub>;
export const makePubSub = () =>
  createPubSub<{ applicationUpdated: [userId: number, payload: any] }>();
