chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  if (msg.target !== 'offscreen' || msg.type !== 'fetchAll') return;
  fetchAll(msg.manual).then(reply, (e) => reply({ shipments: [], errors: [e.message], loggedOut: [], deliveredManual: [], updated: Date.now() }));
  return true;
});
