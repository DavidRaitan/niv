// The core files are UMD: in the node tests they load each other with
// require(); in Chrome they meet on globalThis. No node types are installed,
// so only this one name is declared.
declare function require(id: string): any;
