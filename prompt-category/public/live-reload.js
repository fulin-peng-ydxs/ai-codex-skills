// 独立于编辑器模块运行，应用代码存在语法错误时也能在修复后重新加载。
const initial = document.querySelector('meta[name="code-version"]').content;
let previous = initial;

async function checkVersion() {
  try {
    const response = await fetch('/api/code-version', { signal: AbortSignal.timeout(5000) });
    if (response.ok) {
      const { version, storeRevision } = await response.json();
      if (storeRevision) window.dispatchEvent(new CustomEvent('prompt-store-version', { detail: storeRevision }));
      // 合并连续写入。编辑器可在草稿尚未保存时取消本次刷新。
      const stable = previous === version;
      previous = version;
      if (stable && version && version !== initial &&
          window.dispatchEvent(new Event('prompt-studio-reload', { cancelable: true }))) {
        location.reload();
        return;
      }
    }
  } catch {
    // 服务切换或编辑器替换文件期间可能暂时不可用，下一轮重试。
  }
  setTimeout(checkVersion, 1000);
}

setTimeout(checkVersion, 1000);
