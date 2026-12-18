// A reader notice from onReaderNotices: drawn by the host, no frame. And an
// onEmailOpen that does nothing: the guard counts when the open message
// reaches the plugin (after the body has been drawn) and how large it is.
exports.hooks = {
  onReaderNotices: function () {
    return [{ id: 'n1', tone: 'info', title: 'Guard notice', text: 'Drawn by the host.' }];
  },
  onEmailOpen: function () {},
};
exports.activate = function activate() {};
