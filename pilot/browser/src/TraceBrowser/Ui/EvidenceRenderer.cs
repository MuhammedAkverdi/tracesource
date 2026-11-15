using System.IO;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using Microsoft.Win32;
using Trace.Browser.Trace;

namespace Trace.Browser.Ui;

/// <summary>
/// Draws an <see cref="EvidenceView"/> as the vertically stacked graph cards of
/// V10 section 18, or as the H5 structured observation/static view when
/// <see cref="EvidenceView.SummaryCard"/> is present.
///
/// This is presentation only. It shows the verification state the evidence slice
/// carried and cannot promote UNVERIFIED or TRACE_STOPPED to CONFIRMED; the colour
/// of a card is chosen from that state, never the other way round.
/// </summary>
internal static class EvidenceRenderer
{
    private static readonly Brush Confirmed = new SolidColorBrush(Color.FromRgb(0x15, 0x7F, 0x3C));
    private static readonly Brush Observed = new SolidColorBrush(Color.FromRgb(0x0D, 0x74, 0x52));
    private static readonly Brush Unverified = new SolidColorBrush(Color.FromRgb(0xB4, 0x53, 0x09));
    private static readonly Brush Stopped = new SolidColorBrush(Color.FromRgb(0xB9, 0x1C, 0x1C));
    private static readonly Brush Ink = new SolidColorBrush(Color.FromRgb(0x11, 0x18, 0x27));
    private static readonly Brush Muted = new SolidColorBrush(Color.FromRgb(0x6B, 0x72, 0x80));
    private static readonly Brush Line = new SolidColorBrush(Color.FromRgb(0xD1, 0xD5, 0xDB));
    private static readonly Brush StopFill = new SolidColorBrush(Color.FromRgb(0xFE, 0xF2, 0xF2));
    private static readonly Brush SummaryFill = new SolidColorBrush(Color.FromRgb(0xF0, 0xFD, 0xF4));
    private static readonly Brush WriteBoxFill = new SolidColorBrush(Color.FromRgb(0xFF, 0xFB, 0xEB));
    private static readonly Brush WriteBoxBorder = new SolidColorBrush(Color.FromRgb(0xF5, 0x9E, 0x0B));
    private static readonly Brush WriteBadgeFill = new SolidColorBrush(Color.FromRgb(0xDC, 0x26, 0x26));
    private static readonly Brush ReadBadgeFill = new SolidColorBrush(Color.FromRgb(0x03, 0x69, 0xA1));
    private static readonly Brush StepBadgeFill = new SolidColorBrush(Color.FromRgb(0x1E, 0x29, 0x3B));
    private static readonly Brush SoftBg = new SolidColorBrush(Color.FromRgb(0xF9, 0xFA, 0xFB));

    static EvidenceRenderer()
    {
        foreach (var brush in new[]
                 {
                     Confirmed, Observed, Unverified, Stopped, Ink, Muted, Line, StopFill,
                     SummaryFill, WriteBoxFill, WriteBoxBorder, WriteBadgeFill, ReadBadgeFill, StepBadgeFill, SoftBg
                 })
        {
            brush.Freeze();
        }
    }

    public static void Render(Panel target, EvidenceView view)
    {
        target.Children.Clear();
        RenderClickHistory(target, view);

        if (view.SummaryCard is not null)
        {
            RenderStructuredObserveView(target, view);
            return;
        }

        foreach (var card in view.Cards)
        {
            if (card.Kind == "edge")
            {
                target.Children.Add(new TextBlock
                {
                    Text = card.Text,
                    Foreground = Muted,
                    FontFamily = new FontFamily("Consolas"),
                    FontSize = 11,
                    Margin = new Thickness(6, 3, 0, 3)
                });
                continue;
            }

            var isStop = card.Type == "TRACE STOPPED";
            var stateBrush = card.State switch
            {
                "CONFIRMED" => Confirmed,
                "GOZLENDI" => Observed,
                "STOPPED" => Stopped,
                _ => Unverified
            };

            var header = new Grid();
            header.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            header.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

            var type = new TextBlock
            {
                Text = card.Type,
                Foreground = Ink,
                FontSize = 11,
                FontWeight = FontWeights.Bold
            };
            Grid.SetColumn(type, 0);

            var state = new TextBlock
            {
                Text = card.State,
                Foreground = stateBrush,
                FontSize = 10,
                FontWeight = FontWeights.SemiBold
            };
            Grid.SetColumn(state, 1);

            header.Children.Add(type);
            header.Children.Add(state);

            var body = new StackPanel();
            body.Children.Add(header);

            var isCompact = card.State == "GOZLENDI" || card.State == "BELIRSIZ" ||
                (card.State is not null && card.State.StartsWith("STATIK", StringComparison.Ordinal));

            if (!string.IsNullOrEmpty(card.Content))
            {
                body.Children.Add(new TextBlock
                {
                    Text = card.Content,
                    Foreground = isStop ? Stopped : Ink,
                    FontFamily = new FontFamily("Consolas"),
                    FontSize = isCompact ? 10.5 : 11,
                    TextWrapping = TextWrapping.Wrap,
                    Margin = new Thickness(0, isCompact ? 2 : 4, 0, 0)
                });
            }

            target.Children.Add(new Border
            {
                Tag = card,
                Background = isStop ? StopFill : Brushes.White,
                BorderBrush = isStop ? Stopped : Line,
                BorderThickness = new Thickness(1),
                CornerRadius = new CornerRadius(4),
                Padding = isCompact ? new Thickness(8, 4, 8, 5) : new Thickness(10, 8, 10, 9),
                Margin = isCompact ? new Thickness(0, 0, 0, 3) : new Thickness(0),
                Child = body
            });
        }
    }

    /// <summary>Etkilesimli gozlem: son tiklamalarin kisa listesi (en yeni ustte).</summary>
    private static void RenderClickHistory(Panel target, EvidenceView view)
    {
        if (view.ClickHistory is not { Count: > 0 } history) return;
        var box = new StackPanel { Margin = new Thickness(0, 0, 0, 8) };
        box.Children.Add(new TextBlock
        {
            Text = "Tıklama geçmişi (son " + history.Count + ")",
            Foreground = Muted,
            FontSize = 10.5,
            FontWeight = FontWeights.Bold,
            Margin = new Thickness(0, 0, 0, 3)
        });
        foreach (var item in history)
        {
            box.Children.Add(new TextBlock
            {
                Text = (item.IsCurrent ? "> " : "  ") + "#" + item.Seq + "  " + item.Label + (string.IsNullOrEmpty(item.Status) ? string.Empty : "  [" + item.Status + "]"),
                Foreground = item.IsCurrent ? Ink : Muted,
                FontFamily = new FontFamily("Consolas"),
                FontSize = 10.5,
                FontWeight = item.IsCurrent ? FontWeights.Bold : FontWeights.Normal,
                TextTrimming = TextTrimming.CharacterEllipsis
            });
        }
        target.Children.Add(new Border
        {
            Background = SummaryFill,
            BorderBrush = Line,
            BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(4),
            Padding = new Thickness(7, 5, 7, 5),
            Margin = new Thickness(0, 0, 0, 4),
            Child = box
        });
    }

    private static void RenderStructuredObserveView(Panel target, EvidenceView view)
    {
        var summary = view.SummaryCard!;
        var written = view.WrittenTables ?? [];
        var specificReads = view.SpecificReadTables ?? [];
        var commonReads = view.CommonReadTables ?? [];
        var ambiguous = view.AmbiguousTables ?? [];
        var mainChain = view.MainChain ?? [];
        var sideCalls = view.SideCalls ?? [];
        var techDetails = view.TechnicalDetails ?? [];

        // 0. Action Bar: Kopyala + Disa Aktar (JSON / Markdown)
        var actionBar = new WrapPanel { Margin = new Thickness(0, 0, 0, 7) };
        var copyBtn = CreateActionButton("Kopyala (Duz Metin)");
        copyBtn.Click += (_, _) =>
        {
            if (string.IsNullOrEmpty(view.CopyText)) return;
            try
            {
                Clipboard.SetText(view.CopyText);
                copyBtn.Content = "Kopyalandi";
            }
            catch
            {
            }
        };
        var jsonBtn = CreateActionButton("Disa Aktar (JSON)");
        jsonBtn.Click += (_, _) => SaveExportFile(view.ExportJson, "trace-zincir.json", "JSON (*.json)|*.json");
        var mdBtn = CreateActionButton("Disa Aktar (Markdown)");
        mdBtn.Click += (_, _) => SaveExportFile(view.ExportMarkdown, "trace-zincir.md", "Markdown (*.md)|*.md");
        actionBar.Children.Add(copyBtn);
        actionBar.Children.Add(jsonBtn);
        actionBar.Children.Add(mdBtn);
        target.Children.Add(actionBar);

        // Warning banner at top if any ambiguous SQL / table exists
        if (!string.IsNullOrEmpty(summary.Warning))
        {
            target.Children.Add(new Border
            {
                Background = StopFill,
                BorderBrush = Stopped,
                BorderThickness = new Thickness(1.5),
                CornerRadius = new CornerRadius(4),
                Padding = new Thickness(8, 5, 8, 5),
                Margin = new Thickness(0, 0, 0, 6),
                Child = new TextBlock
                {
                    Text = summary.Warning,
                    Foreground = Stopped,
                    FontSize = 10.5,
                    FontWeight = FontWeights.Bold,
                    TextWrapping = TextWrapping.Wrap
                }
            });
        }

        // 1. Ust Ozet Karti (Turkce)
        var summaryAccent = summary.IsObserved
            ? (summary.ReviewRequired ? Unverified : Observed)
            : (summary.ReviewRequired ? Unverified : Confirmed);
        var summaryStack = new StackPanel();
        var badgeRow = new DockPanel { Margin = new Thickness(0, 0, 0, 4) };
        var badgeBorder = new Border
        {
            Background = summaryAccent,
            CornerRadius = new CornerRadius(3),
            Padding = new Thickness(6, 1, 6, 2),
            Child = new TextBlock
            {
                Text = summary.ConfidenceBadge ?? (summary.IsObserved ? "Gozlendi" : "Statik"),
                Foreground = Brushes.White,
                FontSize = 9.5,
                FontWeight = FontWeights.Bold
            }
        };
        DockPanel.SetDock(badgeBorder, Dock.Left);
        badgeRow.Children.Add(badgeBorder);
        badgeRow.Children.Add(new TextBlock
        {
            Text = "  " + (summary.Note ?? "bu çalıştırmada gözlendi"),
            Foreground = Observed,
            FontSize = 10,
            FontWeight = FontWeights.SemiBold,
            VerticalAlignment = VerticalAlignment.Center
        });
        summaryStack.Children.Add(badgeRow);

        summaryStack.Children.Add(new TextBlock
        {
            Text = summary.Headline ?? string.Empty,
            Foreground = Ink,
            FontSize = 11,
            FontWeight = FontWeights.Bold,
            TextWrapping = TextWrapping.Wrap
        });

        target.Children.Add(new Border
        {
            Background = SummaryFill,
            BorderBrush = summaryAccent,
            BorderThickness = new Thickness(3, 1, 1, 1),
            CornerRadius = new CornerRadius(4),
            Padding = new Thickness(8, 6, 8, 6),
            Margin = new Thickness(0, 0, 0, 7),
            Child = summaryStack
        });

        // 2. Tablolar: YAZILANLAR ustte vurgulu
        var writeStack = new StackPanel();
        writeStack.Children.Add(new TextBlock
        {
            Text = $"YAZILAN TABLOLAR ({written.Count})",
            Foreground = Ink,
            FontSize = 10.5,
            FontWeight = FontWeights.Bold,
            Margin = new Thickness(0, 0, 0, 4)
        });

        foreach (var amb in ambiguous)
        {
            writeStack.Children.Add(CreateTableRowElement(amb, Stopped));
        }

        if (written.Count == 0)
        {
            writeStack.Children.Add(new TextBlock
            {
                Text = "Bu tıklamada yazılan tablo (INSERT/UPDATE/DELETE/MERGE/SP) gözlenmedi.",
                Foreground = Muted,
                FontSize = 10,
                FontStyle = FontStyles.Italic
            });
        }
        else
        {
            foreach (var wt in written)
            {
                writeStack.Children.Add(CreateTableRowElement(wt, WriteBadgeFill));
            }
        }

        target.Children.Add(new Border
        {
            Background = WriteBoxFill,
            BorderBrush = WriteBoxBorder,
            BorderThickness = new Thickness(1.5),
            CornerRadius = new CornerRadius(4),
            Padding = new Thickness(8, 5, 8, 5),
            Margin = new Thickness(0, 0, 0, 6),
            Child = writeStack
        });

        // OKUNANLAR katlanabilir liste + Ortak okumalar katlanabilir grup
        var totalReads = specificReads.Count + commonReads.Count;
        var readSpecStack = new StackPanel { Margin = new Thickness(6, 3, 0, 2) };
        if (specificReads.Count == 0)
        {
            readSpecStack.Children.Add(new TextBlock
            {
                Text = "Bu tıklamaya özgü ek okuma yok.",
                Foreground = Muted,
                FontSize = 10,
                FontStyle = FontStyles.Italic
            });
        }
        else
        {
            foreach (var rt in specificReads)
            {
                readSpecStack.Children.Add(CreateTableRowElement(rt, ReadBadgeFill));
            }
        }

        var specificPreview = specificReads.Count > 0
            ? string.Join(", ", specificReads.Take(3).Select(x => x.Table)) + (specificReads.Count > 3 ? $" +{specificReads.Count - 3}" : "")
            : "yok";
        var readExpander = new Expander
        {
            Header = new TextBlock
            {
                Text = $"OKUNAN TABLOLAR ({totalReads} tablo — bu tıklamaya özgü {specificReads.Count}: {specificPreview})",
                Foreground = Ink,
                FontSize = 10,
                FontWeight = FontWeights.SemiBold,
                TextWrapping = TextWrapping.Wrap
            },
            IsExpanded = false,
            Margin = new Thickness(0),
            Content = readSpecStack
        };
        target.Children.Add(new Border
        {
            Background = Brushes.White,
            BorderBrush = Line,
            BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(4),
            Padding = new Thickness(6, 3, 6, 3),
            Margin = new Thickness(0, 0, 0, 5),
            Child = readExpander
        });

        if (commonReads.Count > 0)
        {
            var commonStack = new StackPanel { Margin = new Thickness(6, 3, 0, 2) };
            foreach (var ct in commonReads)
            {
                commonStack.Children.Add(CreateTableRowElement(ct, ReadBadgeFill));
            }
            var commonPreview = string.Join(", ", commonReads.Take(4).Select(x => x.Table)) + (commonReads.Count > 4 ? $" +{commonReads.Count - 4}" : "");
            var commonExpander = new Expander
            {
                Header = new TextBlock
                {
                    Text = $"Ortak okumalar ({commonReads.Count} tablo — oturumda tekrarlanan: {commonPreview})",
                    Foreground = Muted,
                    FontSize = 10,
                    FontWeight = FontWeights.SemiBold,
                    TextWrapping = TextWrapping.Wrap
                },
                IsExpanded = false,
                Content = commonStack
            };
            target.Children.Add(new Border
            {
                Background = SoftBg,
                BorderBrush = Line,
                BorderThickness = new Thickness(1),
                CornerRadius = new CornerRadius(4),
                Padding = new Thickness(6, 2, 6, 2),
                Margin = new Thickness(0, 0, 0, 6),
                Child = commonExpander
            });
        }

        // 3. Zincir: Ana yol kisa
        target.Children.Add(new TextBlock
        {
            Text = $"ZİNCİR — ANA YOL ({mainChain.Count} adım)",
            Foreground = Ink,
            FontSize = 10.5,
            FontWeight = FontWeights.Bold,
            Margin = new Thickness(0, 2, 0, 4)
        });

        foreach (var step in mainChain)
        {
            target.Children.Add(CreateChainStepElement(step));
        }

        // Yan cagrilar (log, cache, filter) katlanabilir
        if (sideCalls.Count > 0)
        {
            var sideStack = new StackPanel { Margin = new Thickness(4, 3, 0, 2) };
            foreach (var sc in sideCalls)
            {
                sideStack.Children.Add(CreateChainStepElement(sc, isSideCall: true));
            }
            var sidePreview = string.Join(", ", sideCalls.Take(2).Select(s => $"{s.SideCallCategory ?? "Yan"}: {s.Title}")) +
                              (sideCalls.Count > 2 ? $" +{sideCalls.Count - 2}" : "");
            var sideExpander = new Expander
            {
                Header = new TextBlock
                {
                    Text = $"Yan cagrilar ({sideCalls.Count} — {sidePreview})",
                    Foreground = Muted,
                    FontSize = 10,
                    FontWeight = FontWeights.SemiBold,
                    TextWrapping = TextWrapping.Wrap
                },
                IsExpanded = false,
                Content = sideStack
            };
            target.Children.Add(new Border
            {
                Background = SoftBg,
                BorderBrush = Line,
                BorderThickness = new Thickness(1),
                CornerRadius = new CornerRadius(4),
                Padding = new Thickness(6, 2, 6, 2),
                Margin = new Thickness(0, 3, 0, 5),
                Child = sideExpander
            });
        }

        // Ic kodlar ve span id yalniz "Teknik ayrinti" altinda
        if (techDetails.Count > 0)
        {
            var techStack = new StackPanel { Margin = new Thickness(4, 3, 0, 2) };
            foreach (var td in techDetails)
            {
                techStack.Children.Add(new TextBlock
                {
                    Text = td,
                    Foreground = Muted,
                    FontFamily = new FontFamily("Consolas"),
                    FontSize = 9.5,
                    TextWrapping = TextWrapping.Wrap,
                    Margin = new Thickness(0, 1, 0, 1)
                });
            }
            var techExpander = new Expander
            {
                Header = new TextBlock
                {
                    Text = $"Teknik ayrıntı (span id, ic kodlar, neden aciklamalari — {techDetails.Count} satır)",
                    Foreground = Muted,
                    FontSize = 9.5,
                    FontWeight = FontWeights.SemiBold
                },
                IsExpanded = false,
                Content = techStack
            };
            target.Children.Add(new Border
            {
                Background = SoftBg,
                BorderBrush = Line,
                BorderThickness = new Thickness(1),
                CornerRadius = new CornerRadius(4),
                Padding = new Thickness(6, 2, 6, 2),
                Margin = new Thickness(0, 2, 0, 4),
                Child = techExpander
            });
        }
    }

    private static Button CreateActionButton(string label)
    {
        return new Button
        {
            Content = label,
            FontSize = 10,
            FontWeight = FontWeights.SemiBold,
            Padding = new Thickness(7, 3, 7, 3),
            Margin = new Thickness(0, 0, 5, 3),
            Background = Brushes.White,
            Foreground = Ink,
            BorderBrush = Line,
            BorderThickness = new Thickness(1)
        };
    }

    private static void SaveExportFile(string? content, string defaultFileName, string filter)
    {
        if (string.IsNullOrEmpty(content)) return;
        try
        {
            var dlg = new SaveFileDialog
            {
                FileName = defaultFileName,
                Filter = filter
            };
            if (dlg.ShowDialog() == true && !string.IsNullOrWhiteSpace(dlg.FileName))
            {
                File.WriteAllText(dlg.FileName, content);
            }
        }
        catch
        {
        }
    }

    private static UIElement CreateTableRowElement(ObserveTableItemView item, Brush opBadgeBrush)
    {
        var rowStack = new StackPanel { Margin = new Thickness(0, 2, 0, 3) };
        var topGrid = new Grid();
        topGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        topGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        topGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

        var opBadge = new Border
        {
            Background = opBadgeBrush,
            CornerRadius = new CornerRadius(3),
            Padding = new Thickness(5, 1, 5, 1),
            Margin = new Thickness(0, 0, 6, 0),
            VerticalAlignment = VerticalAlignment.Center,
            Child = new TextBlock
            {
                Text = item.OperationLabel ?? "SQL",
                Foreground = Brushes.White,
                FontFamily = new FontFamily("Consolas"),
                FontSize = 9.5,
                FontWeight = FontWeights.Bold
            }
        };
        Grid.SetColumn(opBadge, 0);

        var tableName = new TextBlock
        {
            Text = item.Table ?? "BELIRSIZ",
            Foreground = Ink,
            FontSize = 10.5,
            FontWeight = FontWeights.Bold,
            VerticalAlignment = VerticalAlignment.Center,
            TextWrapping = TextWrapping.Wrap
        };
        Grid.SetColumn(tableName, 1);

        var srcText = new TextBlock
        {
            Text = item.SourceLabel ?? "Gozlendi",
            Foreground = Observed,
            FontSize = 9.5,
            FontWeight = FontWeights.SemiBold,
            VerticalAlignment = VerticalAlignment.Center
        };
        Grid.SetColumn(srcText, 2);

        topGrid.Children.Add(opBadge);
        topGrid.Children.Add(tableName);
        topGrid.Children.Add(srcText);
        rowStack.Children.Add(topGrid);

        var extraOps = !string.IsNullOrEmpty(item.AllOperationsLabel) && item.AllOperationsLabel != item.OperationLabel
            ? $" (islemler: {item.AllOperationsLabel})"
            : string.Empty;
        rowStack.Children.Add(new TextBlock
        {
            Text = (item.Location ?? "—:—") + extraOps,
            Foreground = Muted,
            FontFamily = new FontFamily("Consolas"),
            FontSize = 9.5,
            TextWrapping = TextWrapping.Wrap,
            Margin = new Thickness(2, 1, 0, 0)
        });

        return rowStack;
    }

    private static UIElement CreateChainStepElement(ObserveChainStepView step, bool isSideCall = false)
    {
        var srcBrush = step.IsObserved
            ? Observed
            : (step.ReviewRequired ? Unverified : Confirmed);

        var header = new Grid();
        header.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        header.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        header.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

        var labelText = isSideCall && !string.IsNullOrEmpty(step.SideCallCategory)
            ? $"{step.LabelTr} · {step.SideCallCategory}"
            : (step.LabelTr ?? step.Kind ?? "Halka");

        var labelBadge = new Border
        {
            Background = StepBadgeFill,
            CornerRadius = new CornerRadius(3),
            Padding = new Thickness(5, 1, 5, 1),
            Margin = new Thickness(0, 0, 6, 0),
            VerticalAlignment = VerticalAlignment.Center,
            Child = new TextBlock
            {
                Text = labelText,
                Foreground = Brushes.White,
                FontSize = 9.5,
                FontWeight = FontWeights.Bold
            }
        };
        Grid.SetColumn(labelBadge, 0);

        var titleBlock = new TextBlock
        {
            Text = step.Title ?? string.Empty,
            Foreground = Ink,
            FontSize = 10.5,
            FontWeight = FontWeights.SemiBold,
            VerticalAlignment = VerticalAlignment.Center,
            TextWrapping = TextWrapping.Wrap
        };
        Grid.SetColumn(titleBlock, 1);

        var srcLabel = new TextBlock
        {
            Text = (step.SourceLabelTr ?? string.Empty) + (!step.IsObserved && step.ReviewRequired ? " · İncele" : string.Empty),
            Foreground = srcBrush,
            FontSize = 9.5,
            FontWeight = FontWeights.SemiBold,
            VerticalAlignment = VerticalAlignment.Center,
            Margin = new Thickness(4, 0, 0, 0)
        };
        Grid.SetColumn(srcLabel, 2);

        header.Children.Add(labelBadge);
        header.Children.Add(titleBlock);
        header.Children.Add(srcLabel);

        var body = new StackPanel();
        body.Children.Add(header);
        if (!string.IsNullOrEmpty(step.Location))
        {
            body.Children.Add(new TextBlock
            {
                Text = step.Location,
                Foreground = Muted,
                FontFamily = new FontFamily("Consolas"),
                FontSize = 9.5,
                TextWrapping = TextWrapping.Wrap,
                Margin = new Thickness(0, 2, 0, 0)
            });
        }

        var tooltip = step.ReasonTooltips is { Count: > 0 }
            ? string.Join(Environment.NewLine, step.ReasonTooltips)
            : null;

        return new Border
        {
            Background = Brushes.White,
            BorderBrush = Line,
            BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(4),
            Padding = new Thickness(7, 4, 7, 4),
            Margin = new Thickness(0, 0, 0, 3),
            ToolTip = tooltip,
            Child = body
        };
    }

    public static void Clear(Panel target) => target.Children.Clear();
}
