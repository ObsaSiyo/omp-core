# SFTP backend

## Responsibility and transport

[sftp-backend/](../features/sftp-backend/) implements file and stream operations through an injected subsystem runner. It imports no other feature. The composition root supplies the [connections](connections.md) runner, which starts `ssh -s … sftp`; OpenSSH retains authentication, agent use, `ssh_config`, proxies, host-key policy, and connection sharing. No remote command shell or host probe is required.

`ssh2-streams` supplies its public standalone SFTP protocol implementation and filesystem streams. It does not handle the SSH handshake. This is an older dependency, not a claim of current maintenance or a security audit.

## Public APIs

Pass `transport: "sftp"` to the existing buffered file, directory, stat, edit, and HOME APIs. Shell transfers remain the default. SFTP HOME is the subsystem's `realpath(".")`, which can differ from shell HOME on a chrooted server; the caches are separate.

`uploadRemoteFile(target, path, readable, options)` and `downloadRemoteFile(target, path, writable, options)` always use SFTP. They consume/end the supplied Node streams, honor backpressure, and return `{ bytesTransferred, totalBytes? }`. `onProgress` reports payload bytes; upload progress reaching the total does not mean the subsequent commit has succeeded. A zero-byte transfer can complete without a progress callback. Download totals are an initial size snapshot, not a guarantee against unrelated modifications.

Uploads accept optional `size` and `atomic`. A size mismatch, source error, or throwing progress callback fails before committing. Buffered reads fetch only the requested limit plus one byte. Directory enumeration is batched and limited to 1 MiB. Streaming and guarded checksum calculation do not buffer the whole file. Streams are never automatically retried, including downloads whose destination has already received bytes.

## Writes and concurrency

Writes stage an exclusively created, mode-0600 file beside the destination, then acquire the same exclusive `.omp-lock` marker used by the shell backends. Cooperating writers to the same path cannot both successfully apply the same guarded checksum. Contention raises `RemoteFileBusyError`; existing markers are never stolen. This is not a transaction against unrelated writers or different hard-link paths. The marker suffix is reserved for this protocol.

Default existing-file writes preserve identity by streaming the completed staging file back into the original file. This needs an additional network pass and can still fail partway through the in-place commit. Symlinks are replaced, not followed; directories and special-file destinations are rejected. New parent directories are private.

`atomic: true` uses the server's OpenSSH atomic-rename extension, never an unlink/rename fallback. Unsupported servers raise `RemoteAtomicWriteUnsupportedError`; denied or failed operations propagate. Atomic writes reject symlinks, check existing-file write permission, and preserve ordinary POSIX mode bits where the server supports them. Replacement changes file identity; ownership, ACLs, extended attributes, and hard-link relationships are not promised to survive. Atomic visibility is not a power-loss durability guarantee.

Cancellation permits up to five seconds for an in-flight operation and owned-artifact cleanup before terminating the subsystem. A disconnect or killed remote process can leave staging files or a lock marker. Subsequent writes fail closed on that marker: investigate the owning operation before manually removing it. Cancellation during a commit can have an uncertain outcome; do not blindly replay the write.

## Verification

[Local subsystem tests](../tests/sftp-backend/transfers.test.ts) run against the real `sftp-server` executable, without SSH authentication. Set `OMP_TEST_SFTP_SERVER` if it is outside the standard locations. Those tests skip when it is unavailable.

Explicitly verify configured remote aliases, including Windows, with:

```sh
OMP_TEST_SFTP_SSH=linux-host,windows-host bun test tests/sftp-backend/transfers-live.test.ts
```

The live tests create and remove only unique fixture directories under SFTP HOME. They exercise binary paths, guarded edits, streaming, progress, and atomic replacement or its explicit unsupported-capability failure.
