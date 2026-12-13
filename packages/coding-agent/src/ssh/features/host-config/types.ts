import type { z } from "zod";
import type { sshConfigFileSchema, sshHostConfigSchema } from "./schema";

export type SSHHostConfig = z.infer<typeof sshHostConfigSchema>;
export type SSHConfigFile = z.infer<typeof sshConfigFileSchema>;
