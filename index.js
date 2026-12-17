/**
 * Host half of the conversation chime bundle.
 *
 * The whole feature lives in the browser: the chime is synthesized with Web
 * Audio from the Client's own Session status, so nothing here talks to the
 * model, the filesystem, or the network. The row still exists because the
 * Client bundle is composed from an active Loader entry of the same package.
 */
export function apply() {}
