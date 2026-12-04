(() => {
  const demo = document.getElementById('classifierDemo');
  const input = document.getElementById('classifierInput');
  const status = document.getElementById('classifierOutput');

  async function run(body) {
    demo.disabled = input.disabled = true;
    status.textContent = '正在本机训练与评估…';
    try {
      const response = await fetch('/api/eeg/classify', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body,
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || '分类失败');
      const heading = data.demo ? '合成示例 · 仅用于检查功能' : '所选数据';
      status.textContent = [
        `${heading} · 训练 ${data.train_count} 条 / 测试 ${data.test_count} 条`,
        ...Object.entries(data.results).map(([name, result]) => result.error
          ? `${name} · ${result.error}`
          : `${name} · 平衡准确率 ${(result.balanced_accuracy * 100).toFixed(1)}% · 混淆矩阵 ${JSON.stringify(result.confusion)}`),
      ].join('\n');
    } catch (error) {
      status.textContent = error.message;
    } finally {
      demo.disabled = input.disabled = false;
      input.value = '';
    }
  }

  demo.addEventListener('click', () => run('{"demo":true}'));
  input.addEventListener('change', () => {
    const file = input.files[0];
    if (!file) return;
    if (file.size > 32 * 1024 * 1024) {
      status.textContent = '试次 JSON 最大 32 MB。';
      input.value = '';
      return;
    }
    run(file);
  });
})();
