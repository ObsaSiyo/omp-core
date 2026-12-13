import { z } from "zod";

const schema = z.object({
	concurrency: z.number().int().positive().default(4),
	maxQueued: z.number().int().nonnegative().default(32),
	retries: z.number().int().min(0).max(2).default(1),
	retryDelayMs: z.number().int().nonnegative().max(1_000).default(100),
});

export type SSHResilienceOptions = z.input<typeof schema>;
export const parseResilienceOptions = (options: SSHResilienceOptions) => schema.parse(options);
