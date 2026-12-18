// A sidebar section the host draws from data, remembered for the next load.
exports.activate = function activate(api) {
  api.ui.setSidebarSection({ title: 'Guard rows', rows: [{ id: 'a', label: 'First row', detail: '1' }, { id: 'b', label: 'Second row' }] });
};
