// onEmailsFetched takes 20 s, then gives the rows back unchanged. The list
// must not wait for it.
exports.hooks = {
  onEmailsFetched: function (emails) {
    return new Promise(function (resolve) { setTimeout(function () { resolve(emails); }, 20000); });
  },
};
exports.activate = function activate() {};
