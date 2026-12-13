import type { ReactNode } from "react";
import { useCollabConnection } from "./hooks/use-collab-connection";
import { useViewportHeight } from "./hooks/use-viewport-height";
import { ConnectScreen } from "./components/shell/ConnectScreen";
import { Session } from "./components/shell/Session";
import "./components/shell/shell.css";

export function App(): ReactNode {
	const { client, connectError, defaultName, connect, leave, rejoin } = useCollabConnection();
	useViewportHeight();

	if (!client) {
		return <ConnectScreen defaultName={defaultName} error={connectError} onConnect={connect} />;
	}
	return <Session client={client} onLeave={leave} onRejoin={rejoin} />;
}
