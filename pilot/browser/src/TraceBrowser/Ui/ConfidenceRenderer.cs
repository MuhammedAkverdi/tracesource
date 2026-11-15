using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using Trace.Browser.Trace;

namespace Trace.Browser.Ui;

internal static class ConfidenceRenderer
{
    private static Brush Color(double value) => ConfidenceView.ColorBand(value) switch
    { "green" => Brushes.ForestGreen, "yellow" => Brushes.DarkGoldenrod, _ => Brushes.Gray };

    public static void Render(Panel target, ConfidenceView view)
    {
        target.Children.Clear();
        target.Children.Add(new TextBlock { Text = $"GÜVEN ZİNCİRİ (min): {view.Confidence:F3} — {view.Label}",
            Foreground = Color(view.Confidence), FontSize = 20, FontWeight = FontWeights.Bold, TextWrapping = TextWrapping.Wrap, Margin = new Thickness(6) });
        target.Children.Add(new TextBlock { Text = "STATIC_ESTIMATE · Statik bağ güveni ve yerel tarayici gözlemi; olasılık veya çalışmış cagri/SQL kanıtı degildir.",
            Foreground = Brushes.Gray, FontSize = 11, TextWrapping = TextWrapping.Wrap, Margin = new Thickness(6) });
        if (view.Mismatch)
            target.Children.Add(new Border { BorderBrush = Brushes.Red, BorderThickness = new Thickness(2), Margin = new Thickness(6),
                Child = new TextBlock { Text = "İNCELE: gözlenen istek statik zincirle uyuşmuyor", Foreground = Brushes.Red, TextWrapping = TextWrapping.Wrap } });
        var minimum = view.Links.ToList().FindIndex(l => l.Confidence == view.Confidence);
        for (var i = 0; i < view.Links.Count; i++)
        {
            var link = view.Links[i];
            var card = new StackPanel { Margin = new Thickness(6) };
            if (view.ReviewRequired && (minimum < 0 || i > minimum))
            {
                card.Opacity = .5;
                card.Children.Add(new TextBlock { Text = "bu halka önceki belirsiz halkaya bağlı", FontSize = 10, TextWrapping = TextWrapping.Wrap });
            }
            card.Children.Add(new TextBlock { Text = $"{link.Kind}   {link.Confidence:F3}", Foreground = Color(link.Confidence), FontWeight = FontWeights.Bold });
            card.Children.Add(new TextBlock { Text = link.Location, TextWrapping = TextWrapping.Wrap });
            card.Children.Add(new TextBlock { Text = link.Symbol, TextWrapping = TextWrapping.Wrap });
            card.Children.Add(new TextBlock { Text = link.Reasons, FontSize = 10, Foreground = Brushes.Gray, TextWrapping = TextWrapping.Wrap });
            if (link.Observed) card.Children.Add(new TextBlock { Text = "gozlendi", FontSize = 10, Foreground = Brushes.DarkSlateBlue });
            if (link.Reasons.Split(", ").Contains("OBSERVED_ELEMENT_AND_REQUEST_RESOLVE_COMPOSITION"))
                card.Children.Add(new TextBlock { Text = "bilesen kaynagi yok; tiklanan eleman ve isteği tarayicida goruldu", FontSize = 10, TextWrapping = TextWrapping.Wrap });
            target.Children.Add(card);
        }
    }
}
