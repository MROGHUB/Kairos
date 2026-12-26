// Atomic JSON persistence in /appdata.
import fs from 'node:fs';
import path from 'node:path';

export function createStorage(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const file = (name) => path.join(dir, name);
  return {
    read(name, fallback) {
      try {
        return JSON.parse(fs.readFileSync(file(name), 'utf8'));
      } catch (err) {
        if (err.code === 'ENOENT') return fallback;
        // Keep the damaged file for inspection and start clean; Chronos can re-pair this client.
        fs.renameSync(file(name), file(`${name}.corrupt-${Date.now()}`));
        return fallback;
      }
    },
    write(name, value) {
      const tmp = file(`${name}.tmp.${process.pid}.${Date.now()}`);
      const fd = fs.openSync(tmp, 'w', 0o600);
      try {
        fs.writeFileSync(fd, `${JSON.stringify(value, null, 2)}\n`);
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      fs.renameSync(tmp, file(name));
    },
    remove: (name) => fs.rmSync(file(name), { force: true }),
    healthy() {
      try {
        this.write('.health', Date.now());
        return true;
      } catch {
        return false;
      }
    },
  };
}
