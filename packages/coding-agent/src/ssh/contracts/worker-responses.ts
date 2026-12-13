import { z } from "zod";

const id = z.string().min(1);
export const responseSchema = z.discriminatedUnion("type", [
	z.object({ type: z.literal("ready"), version: z.literal(1) }),
	z.object({ type: z.literal("result"), id, result: z.unknown() }),
	z.object({
		type: z.literal("progress"),
		id,
		progress: z.object({
			bytesTransferred: z.number().int().nonnegative(),
			totalBytes: z.number().int().nonnegative().optional(),
		}),
	}),
	z.object({
		type: z.literal("error"),
		id,
		error: z.object({ name: z.string(), message: z.string(), code: z.string().optional() }),
	}),
]);
