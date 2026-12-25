// Stub used only when bundling the standalone proxy host for execution under
// system Node (outside the VS Code extension host). The proxy code references
// the vscode module solely for type annotations, which are erased at compile
// time, so an empty runtime object is sufficient.
module.exports = {};
