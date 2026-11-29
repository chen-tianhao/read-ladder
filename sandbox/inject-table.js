(function () {
  const doc = {
    createdAt: Date.now(),
    blocks: [
      { kind: 'heading', level: 2, text: '3. Bulb and Buzzer' },
      { kind: 'text', text: 'A bulb makes light. A buzzer makes sound.' },
      { kind: 'table', rows: [
        ['Part', 'What it does'],
        ['Cell / Battery', 'Gives the push'],
        ['Wire', 'Carries electricity'],
        ['Bulb', 'Makes light'],
        ['Buzzer', 'Makes sound'],
        ['Switch', 'Turns it ON or OFF']
      ]},
      { kind: 'heading', level: 2, text: '4. The Switch' },
      { kind: 'text', text: 'A switch opens or closes a gap in the circuit.' }
    ]
  };
  const raw = localStorage.getItem('read-ladder:v1');
  const st = raw ? JSON.parse(raw) : {};
  st.customDoc = doc;
  st.customText = '';
  st.docId = 'custom';
  st.uiLang = 'en';
  st.level = 2;
  st.fontPx = 20;
  localStorage.setItem('read-ladder:v1', JSON.stringify(st));
  return 'ok';
})()
