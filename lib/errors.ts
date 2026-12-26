/** An expected refusal. The code is stable for clients, the message is written for the user or model. */
export class CommerceError extends Error {
  constructor(public code: string, message: string) {
    super(message);
  }
}
