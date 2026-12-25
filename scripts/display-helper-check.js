// Manual check of resources/display-helper.ps1 (Windows only).
// Lists the displays, then "moves" the active window to the rectangle it
// already occupies, so nothing visibly changes.
// Usage: node scripts/display-helper-check.js [pid of the process that owns the active window]
const { spawn } = require("child_process");
const path = require("path");
const readline = require("readline");

const exe = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
const script = path.join(__dirname, "..", "resources", "display-helper.ps1");
const owner = process.argv[2] || "0";
const started = Date.now();
const child = spawn(
  exe,
  ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script, "-OwnerPid", owner],
  { windowsHide: true }
);
child.stderr.on("data", (d) => process.stderr.write(d));
child.on("exit", (code) => console.log(`helper exited with ${code}`));

const lines = readline.createInterface({ input: child.stdout });
let step = 0;
let sent = 0;
lines.on("line", (line) => {
  console.log(`[${Date.now() - (sent || started)} ms] ${line}`);
  const reply = JSON.parse(line);
  step += 1;
  sent = Date.now();
  if (step === 1) {
    child.stdin.write("list\n");
  } else if (step === 2 && reply.ok) {
    const w = reply.window;
    child.stdin.write(`move ${w.handle} ${w.x} ${w.y} ${w.width} ${w.height}\n`);
  } else if (step === 3) {
    child.stdin.write("move 1 2 3\n");
  } else if (step === 4) {
    child.stdin.write("move 0 0 0 800 600\n");
  } else if (step === 5) {
    child.stdin.write("bogus; Remove-Item x\n");
  } else {
    child.stdin.write("exit\n");
  }
});
