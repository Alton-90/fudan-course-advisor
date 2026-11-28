/**
 * 复旦大学教务系统「2+X 方案审核 / 学生方案修读情况」页面一键导出脚本
 *
 * 使用方法：
 * 1. 登录教务系统并打开「2+X方案审核」页面，确保各折叠模块已展开；
 * 2. 按 F12 打开开发者工具，切换到 Console（控制台）；
 *    （若浏览器提示禁止粘贴，先输入 allow pasting 回车）
 * 3. 复制本文件全部代码粘贴到控制台并回车，浏览器将自动下载 2plusX_audit.csv。
 */
(() => {
  const docs = [
    document,
    ...Array.from(document.querySelectorAll('iframe'))
      .map((f) => {
        try {
          return f.contentDocument;
        } catch {
          return null;
        }
      })
      .filter(Boolean),
  ];

  const rows = [];
  docs.forEach((d) => {
    d.querySelectorAll('table').forEach((t) => {
      t.querySelectorAll('tr').forEach((tr) => {
        const cells = Array.from(tr.querySelectorAll('th,td')).map(
          (td) => '"' + td.innerText.replace(/\s+/g, ' ').trim().replace(/"/g, '""') + '"'
        );
        if (cells.length) rows.push(cells.join(','));
      });
      rows.push('');
    });
  });

  const blob = new Blob(['\uFEFF' + rows.join('\n')], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = '2plusX_audit.csv';
  a.click();
  console.log('已成功导出 2plusX_audit.csv，总行数:', rows.length);
})();
