(function () {
  const doc = {
    createdAt: Date.now(),
    blocks: [
      { kind: 'heading', level: 1, text: '3. Bulb and Buzzer' },
      { kind: 'text', text: 'A bulb makes light. A buzzer makes sound. They only work when electricity flows through them.' },
      { kind: 'image', assetId: 'demo-a', w: 120, h: 80, alt: 'Bulb' },
      { kind: 'text', text: 'Bulb (light)', captionOf: 'demo-a' },
      { kind: 'table', rows: [['Part', 'What it does'], ['Cell/Battery', 'Gives the push'], ['Wire', 'Carries electricity'], ['Bulb', 'Makes light']] },
      { kind: 'heading', level: 2, text: '4. The Switch' },
      { kind: 'text', text: 'A switch opens or closes a gap in the circuit.' }
    ]
  };
  const raw = localStorage.getItem('read-ladder:v1');
  const st = raw ? JSON.parse(raw) : {};
  st.customDoc = doc;
  st.customText = '';
  st.docId = 'custom';
  st.uiLang = 'zh';
  st.level = 2;
  localStorage.setItem('read-ladder:v1', JSON.stringify(st));
  return 'injected ' + doc.blocks.length + ' blocks';
})()
