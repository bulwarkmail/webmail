// A button in the composer's tools row, drawn by the host.
exports.activate = function activate(api) {
  api.ui.setActions('composer-toolbar-actions', [{ id: 'check', label: 'Guard check', icon: 'check' }]);
};
exports.hooks = { onAction: function () {} };
