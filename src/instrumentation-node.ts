// يُحمَّل فقط في بيئة Node.js: يشغّل عملية البوت مع خادم Next.js.
import { spawn } from "node:child_process";

export function startBotProcess() {
  const g = globalThis as unknown as { __mcBotStarted?: boolean };
  if (g.__mcBotStarted) return;
  g.__mcBotStarted = true;

  let stopping = false;
  let restarts = 0;

  const launch = () => {
    const child = spawn(process.execPath, ["bot/index.js"], { stdio: "inherit", env: process.env });
    child.on("exit", (code) => {
      if (stopping || code === 0) return; // 0 = نسخة أخرى تعمل أو إيقاف مقصود
      restarts += 1;
      const delay = Math.min(30000, 2000 * restarts);
      console.error(`[bot] exited with code ${code}; restarting in ${delay}ms`);
      setTimeout(launch, delay);
    });
    process.on("exit", () => {
      stopping = true;
      child.kill();
    });
  };

  launch();
}
