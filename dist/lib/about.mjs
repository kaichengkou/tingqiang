// 「开源许可与致谢」: the components that ship inside 听腔 and their licences. The texts come from licenses/, which every
// build carries (THIRD_PARTY.md says where each one is from), so this works offline in all three shells.
export const COMPONENTS = [
  {name: '听腔', note: 'GNU 通用公共许可证第 3 版或更新版本 · kaichengkou', file: 'GPL-3.0.txt'},
  {name: '分离模型 UVR-MDX-NET Karaoke 2', note: 'MIT · 来自 UVR（Ultimate Vocal Remover），由 Anjok07、aufr33 训练', file: 'uvr-MIT.txt'},
  {name: '京剧尖团字与上口字表', note: 'CC BY-SA 4.0 · kaichengkou 根据公开资料整理', file: 'opera-pronunciation-CC-BY-SA-4.0.txt'},
  {name: 'CREPE 音高模型', note: 'MIT · Jong Wook Kim 等', file: 'crepe-MIT.txt'},
  {name: 'torchcrepe', note: 'MIT · Max Morrison，导出音高模型的权重', file: 'torchcrepe-MIT.txt'},
  {name: 'ONNX Runtime', note: 'MIT · Microsoft，在本机运行两个模型', file: 'onnxruntime-MIT.txt'},
  {name: 'ONNX Runtime 第三方声明', note: 'ONNX Runtime 所含组件的许可', file: 'onnxruntime-ThirdPartyNotices.txt'},
  {name: 'web-audio-separation', note: 'MIT · Dan Kurtz，浏览器里的人声分离', file: 'web-audio-separation-MIT.txt'},
  {name: 'PFFFT', note: 'BSD 风格许可 · 快速傅里叶变换', file: 'pffft-LICENSE.txt'},
  {name: 'pinyin-pro', note: 'MIT · zh-lx，普通话注音', file: 'pinyin-pro-MIT.txt'},
  {name: 'Signalsmith Stretch', note: 'MIT · Signalsmith Audio，实时移调', file: 'signalsmith-stretch-MIT.txt'},
  {name: 'lamejs', note: 'LGPL-3.0 · Alex Zhukov，MP3 编码，移植自 LAME', file: 'lamejs-LGPL-3.0.txt'},
];

/** Fills the licence dialog the first time and shows its list. */
export function showLicenses(dialog) {
  const list = dialog.querySelector('.license-list'), view = dialog.querySelector('.license-view');
  const title = view.querySelector('strong'), text = view.querySelector('pre');
  const back = () => { view.hidden = true; list.hidden = false; };
  if (!list.childElementCount) {
    for (const item of COMPONENTS) {
      const row = document.createElement('button'), name = document.createElement('strong'), note = document.createElement('small');
      row.type = 'button'; row.className = 'license-row'; name.textContent = item.name; note.textContent = item.note;
      row.append(name, note);
      row.onclick = async () => {
        list.hidden = true; view.hidden = false; title.textContent = item.name; text.textContent = '正在读取…';
        try {
          const response = await fetch(`licenses/${item.file}`);
          if (!response.ok) throw new Error(String(response.status));
          text.textContent = await response.text();
        } catch { text.textContent = `读取失败。许可全文在程序的 licenses 文件夹里：${item.file}`; }
        text.scrollTop = 0;
      };
      list.append(row);
    }
    view.querySelector('button').onclick = back;
  }
  back();
}
