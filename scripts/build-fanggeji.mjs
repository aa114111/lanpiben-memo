// 把 android-native/fanggeji/ 里的模块文件（module.prop、service.sh）生成到 js/fanggeji-files.js，
// 供“防格机守护”卡片在手机上用 root 把模块写进 /data/adb/modules_update/fanggeji（自助安装）。
// 改了 android-native/fanggeji/ 里的文件后重新运行：node scripts/build-fanggeji.mjs
// 测试（scripts/test-fanggeji.mjs）会检查生成结果和源文件一致，忘记重新生成会报错。
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SRC_DIR = join(ROOT, 'android-native', 'fanggeji');
const OUT = join(ROOT, 'js', 'fanggeji-files.js');

// 模块里的文件清单：路径、安装后的权限、源文件
export const FANGGEJI_SOURCES = [
  { path: 'module.prop', mode: '0644', file: 'module.prop' },
  { path: 'service.sh', mode: '0755', file: 'service.sh' },
];

/** 读取源文件生成 js 文件内容（导出给测试复用） */
export function renderFanggejiFilesJs(dir = SRC_DIR) {
  const files = FANGGEJI_SOURCES.map(({ path, mode, file }) => {
    const src = join(dir, file);
    if (!existsSync(src)) throw new Error(`缺少模块源文件：android-native/fanggeji/${file}`);
    return { path, mode, content: readFileSync(src, 'utf8') };
  });
  const prop = files.find((f) => f.path === 'module.prop');
  const version = (prop.content.match(/^version=(.+)$/m) || [])[1] || '';
  return `// 由 scripts/build-fanggeji.mjs 根据 android-native/fanggeji/ 生成，请勿手改（改源文件后重新运行脚本）。\n`
    + `// 防格机守护模块（id: fanggeji）的文件内容；js/fanggeji.js 会把它们 base64 编码后写进 root 安装脚本。\n\n`
    + `export const FANGGEJI_VERSION = ${JSON.stringify(version.trim())};\n\n`
    + `export const FANGGEJI_FILES = [\n`
    + files.map((f) => `  {\n    path: ${JSON.stringify(f.path)},\n    mode: ${JSON.stringify(f.mode)},\n    content: ${JSON.stringify(f.content)},\n  },`).join('\n')
    + `\n];\n`;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const out = renderFanggejiFilesJs();
  writeFileSync(OUT, out);
  console.log(`已生成 js/fanggeji-files.js（${out.length} 字节）`);
}
