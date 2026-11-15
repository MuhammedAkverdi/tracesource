// BankTwin v2 Client-side Scripts
// jQuery 3.7.1 tabanlı UI etkileşimleri

$(function() {
    // 1. Tab Değişimi (.tab-btn)
    $(document).on('click', '.tab-btn', function() {
        var targetSelector = $(this).data('target');
        $('.tab-btn').removeClass('active');
        $(this).addClass('active');
        $('.tab-panel-content').hide();
        $(targetSelector).show();
    });

    // 2. Hesap Detayları Akordeon Aç/Kapa
    $(document).on('click', '#btn-toggle-details-accordion', function() {
        $('#accounts-accordion-details').slideToggle(200);
    });

    // 3. Kart Güvenlik Akordeon Aç/Kapa
    $(document).on('click', '#btn-toggle-card-security-accordion', function() {
        $('#card-security-accordion-panel').slideToggle(200);
    });

    // 4. Tablo İçi Filtreleme (Keyup)
    $(document).on('keyup', '#tx-filter-input', function() {
        var query = $(this).val().toLowerCase();
        $('#account-transactions-table tbody tr').each(function() {
            var text = $(this).text().toLowerCase();
            $(this).toggle(text.indexOf(query) > -1);
        });
    });

    // 5. İşlem Türü Buton Filtresi (ALL, TransferOut, TransferIn)
    $(document).on('click', '.tx-type-filter-btn', function() {
        var type = $(this).data('type');
        $('.tx-type-filter-btn').removeClass('btn-primary').addClass('btn-outline');
        $(this).removeClass('btn-outline').addClass('btn-primary');

        $('#account-transactions-table tbody tr').each(function() {
            if (type === 'ALL') {
                $(this).show();
            } else {
                var rowType = $(this).data('type');
                $(this).toggle(rowType === type);
            }
        });
    });

    // 6. Yardım Modalı Aç
    $(document).on('click', '#btn-open-help-modal', function() {
        $('#help-support-modal').css('display', 'flex');
    });

    // 7. Modal Kapat
    $(document).on('click', '.modal-close-btn', function() {
        $(this).closest('.modal-overlay').hide();
    });

    // 8. Bildirim / Alert Kapat
    $(document).on('click', '.alert-dismiss-btn', function() {
        $(this).closest('.bank-alert').slideUp(150);
    });

    // 9. Hızlı Tutar Seçimi (Transfer Formu)
    $(document).on('click', '.quick-amount-btn', function() {
        var amount = $(this).data('amount');
        $('#input-transfer-amount').val(amount);
    });

    // 10. IBAN Kopyalama
    $(document).on('click', '.btn-copy-iban, .copy-iban-btn', function(e) {
        e.stopPropagation();
        var iban = $(this).data('iban');
        if (navigator.clipboard) {
            navigator.clipboard.writeText(iban);
        }
        var $btn = $(this);
        var originalText = $btn.text();
        $btn.text('Kopyalandı!');
        setTimeout(function() { $btn.text(originalText); }, 1500);
    });

    // 11. Transfer Ön Onay Modalı Açma ve Doğrulama
    $(document).on('click', '#btn-open-transfer-confirm-modal', function() {
        var iban = $('#input-target-iban').val();
        var recipient = $('#input-target-recipient').val();
        var amount = $('#input-transfer-amount').val();

        if (!iban || !recipient || !amount || parseFloat(amount) <= 0) {
            alert('Lütfen tüm zorunlu alanları doldurunuz.');
            return;
        }

        $('#modal-confirm-recipient').text(recipient);
        $('#modal-confirm-iban').text(iban);
        $('#modal-confirm-amount').text(amount);
        $('#transfer-confirm-modal').css('display', 'flex');
    });

    // 12. Hesap Özeti Dışa Aktarma (CSV)
    $(document).on('click', '#btn-export-statement', function() {
        alert('Hesap özeti CSV formatında indirildi (Sentetik İndirme).');
    });

    // 13. Varlık Özeti Yenileme
    $(document).on('click', '#btn-refresh-summary', function() {
        $('#vc-total-balance-display').fadeOut(100).fadeIn(100);
    });

    // 14. Durum Seçici Filtresi (Active / Inactive)
    $(document).on('change', '#select-status-filter', function() {
        var status = $(this).val();
        $('#accounts-main-table tbody tr').each(function() {
            if (status === 'ALL') {
                $(this).show();
            } else {
                var rowStatus = $(this).data('status');
                $(this).toggle(rowStatus === status);
            }
        });
    });

    // 15. Tıklanabilir Satır Navigasyonu (jQuery .on ile location.href)
    $(document).on('click', '.clickable-account-row', function(e) {
        if ($(e.target).closest('a, button, .copy-iban-btn').length > 0) return;
        var href = $(this).data('href');
        if (href) {
            window.location.href = href;
        }
    });

    // 16. Tıklanabilir İşlem Satırı (jQuery .on ile location.href)
    $(document).on('click', '.clickable-tx-row', function(e) {
        if ($(e.target).closest('a, button').length > 0) return;
        var href = $(this).data('href');
        if (href) {
            window.location.href = href;
        }
    });

    // 17. Tıklanabilir Kart Kutusu (jQuery .on ile location.href)
    $(document).on('click', '.clickable-card-box', function(e) {
        if ($(e.target).closest('a, button').length > 0) return;
        var href = $(this).data('href');
        if (href) {
            window.location.href = href;
        }
    });

    // 18. data-location-href ile Genel Navigasyon (jQuery .on)
    $(document).on('click', '[data-location-href]', function() {
        var href = $(this).data('location-href');
        if (href) {
            window.location.href = href;
        }
    });
});

// Satır içi handler fonksiyonları
function printReceipt(refNumber) {
    alert('Dekont Yazdırılıyor: ' + refNumber);
}
