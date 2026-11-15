(function (window) {
    'use strict';

    var BankTwin = {
        formatMoney: function (value) {
            var number = Number(value) || 0;
            return number.toLocaleString('tr-TR', {
                minimumFractionDigits: 2,
                maximumFractionDigits: 2
            });
        }
    };

    window.BankTwin = BankTwin;
})(window);
