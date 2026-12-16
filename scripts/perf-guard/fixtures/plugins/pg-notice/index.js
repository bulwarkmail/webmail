// A reader notice from onReaderNotices: drawn by the host, no frame.
exports.hooks = {
  onReaderNotices: function () {
    return [{ id: 'n1', tone: 'info', title: 'Guard notice', text: 'Drawn by the host.' }];
  },
};
exports.activate = function activate() {};
