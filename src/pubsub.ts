import { createPubSub } from "graphql-yoga";

// Each topic is keyed by user id, so a user only ever receives their own events.
export type PubSub = ReturnType<typeof makePubSub>;
export const makePubSub = () =>
  createPubSub<{
    applicationUpdated: [userId: number, payload: any];
    notificationAdded: [userId: number, payload: any];
  }>();
