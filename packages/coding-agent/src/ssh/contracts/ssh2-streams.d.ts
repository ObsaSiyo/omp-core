import "ssh2-streams";

// Stream ownership options supported by ssh2-streams 0.4.10 but omitted by @types 0.1.13.
declare module "ssh2-streams" {
	interface WriteStreamOptions {
		handle?: Buffer;
		autoClose?: boolean;
	}
}
