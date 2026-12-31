import XLSX from 'xlsx-js-style';
import { Transaction, DEFAULT_CATEGORIES } from '../lib/financeEngine';

export interface ExportExcelOptions {
  transactions: Transaction[];
  userName?: string;
  currency?: string;
  monthlyAllowance?: number;
}

// ─────────────────────────────────────────────────────────────
// BREADBUDDY THEME TOKENS (derived from dashboard & Tailwind tokens)
// ─────────────────────────────────────────────────────────────
const THEME = {
  // Surfaces
  bg: '0F0D13',        // Void black
  surface: '1A1724',   // Dark card panel
  paper: 'F4F0FF',     // Contrast paper

  // Accents
  lime: 'A8E635',      // Toxic Lime (income, savings, positive)
  coral: 'F85C50',     // Neon Coral (expenses, deficits)
  violet: '9B59F5',    // Electric Violet (primary brand, companion)
  lavender: 'B47AEA',  // Soft brand lavender
  pink: 'FF71CE',      // Iridescent Pink

  // Text hierarchy
  textPrimary: 'F2EDFF',   // Near-white with subtle violet tint
  textSecondary: 'A89EC4', // Muted lavender-grey
  textMuted: '5B5272',     // Dark muted labels / hints

  // Borders
  borderDark: '2B2540',    // Solid dark-tinted border
  borderLight: 'E6E0F2',   // Soft table grid line
};

/**
 * Generates and downloads a beautifully themed Excel spreadsheet (.xlsx)
 * faithfully styled after BreadBuddy's dark neo-brutalist dashboard:
 * - Void black & electric violet hero brand header
 * - Dark card KPI summary blocks with signature 4px neon top stripes (Coral, Lime, Violet, Pink)
 * - Brand gradient table column headers (Electric Violet -> Lavender -> Iridescent Pink)
 * - High-contrast data rows with BreadBuddy Coral & Lime badges and amounts
 * - Dark card Grand Total summary row with violet double bottom border
 * - Safety-padded column widths preventing scientific notation and '########' overflow
 */
export function exportSpendingHistoryToExcel({
  transactions,
  userName = 'BreadBuddy User',
  currency = '₹',
  monthlyAllowance = 0,
}: ExportExcelOptions) {
  if (!transactions || transactions.length === 0) {
    throw new Error('No transactions to export!');
  }

  // Sort transactions by date & time descending (latest first)
  const sorted = [...transactions].sort((a, b) => {
    const dateComp = (b.date || '').localeCompare(a.date || '');
    if (dateComp !== 0) return dateComp;
    return (b.time || '').localeCompare(a.time || '');
  });

  // Calculate metrics for KPI summary cards
  let totalExpenses = 0;
  let totalIncome = 0;
  sorted.forEach((t) => {
    const amt = Number(t.amount) || 0;
    if (t.type === 'expense') {
      totalExpenses += Math.round(amt * 100);
    } else {
      totalIncome += Math.round(amt * 100);
    }
  });
  const netBalance = (totalIncome - totalExpenses) / 100;
  totalExpenses /= 100;
  totalIncome /= 100;
  const transactionCount = sorted.length;

  // Category emoji mapping helper
  const categoryEmojiMap = new Map<string, string>();
  DEFAULT_CATEGORIES.forEach((c) => {
    categoryEmojiMap.set(c.value.toLowerCase(), `${c.emoji} ${c.label}`);
  });

  const getCategoryDisplay = (t: Transaction): string => {
    if (!t.category) return 'Other';
    const cleanCat = t.category.toLowerCase().trim();
    if (categoryEmojiMap.has(cleanCat)) {
      return categoryEmojiMap.get(cleanCat)!;
    }
    const emoji = t.emoji || '✨';
    return `${emoji} ${t.category.charAt(0).toUpperCase() + t.category.slice(1)}`;
  };

  const wb = XLSX.utils.book_new();
  const ws: XLSX.WorkSheet = {};
  const merges: XLSX.Range[] = [];

  // Helper to set styled cell
  const setCell = (
    cellRef: string,
    value: any,
    type: 's' | 'n' | 'b' = 's',
    style?: any,
    numFmt?: string
  ) => {
    const cell: any = { v: value, t: type };
    if (style) cell.s = style;
    if (numFmt) cell.z = numFmt;
    ws[cellRef] = cell;
  };

  const colLetter = (colIdx: number): string => String.fromCharCode(65 + colIdx);

  const thinBorder = { style: 'thin', color: { rgb: THEME.borderLight } };

  // ----------------------------------------------------
  // ROW 2: BRAND HERO BANNER (A2:I2 merged) - Void Background
  // ----------------------------------------------------
  const bannerText = '🍞 BREADBUDDY  •  FINANCIAL DASHBOARD & SPENDING REPORT';
  setCell('A2', bannerText, 's', {
    fill: { fgColor: { rgb: THEME.bg } },
    font: { name: 'Segoe UI', sz: 14, bold: true, color: { rgb: THEME.textPrimary } },
    alignment: { horizontal: 'center', vertical: 'center' },
    border: {
      top: { style: 'medium', color: { rgb: THEME.violet } },
      left: { style: 'thin', color: { rgb: THEME.borderDark } },
      right: { style: 'thin', color: { rgb: THEME.borderDark } },
    },
  });
  for (let c = 1; c < 9; c++) {
    setCell(`${colLetter(c)}2`, '', 's', {
      fill: { fgColor: { rgb: THEME.bg } },
      border: {
        top: { style: 'medium', color: { rgb: THEME.violet } },
        right: c === 8 ? { style: 'thin', color: { rgb: THEME.borderDark } } : undefined,
      },
    });
  }
  merges.push({ s: { r: 1, c: 0 }, e: { r: 1, c: 8 } });

  // ----------------------------------------------------
  // ROW 3: SUB-BANNER / REPORT METADATA (A3:I3 merged) - Card Surface
  // ----------------------------------------------------
  const todayDate = new Date().toLocaleDateString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
  const budgetInfo = monthlyAllowance > 0 ? `    •    MONTHLY ALLOWANCE: ${currency}${monthlyAllowance.toLocaleString('en-US')}` : '';
  const subText = `USER: ${userName.toUpperCase()}    •    EXPORTED: ${todayDate.toUpperCase()}    •    CURRENCY: ${currency}${budgetInfo}    •    RECORDS: ${transactionCount}`;
  setCell('A3', subText, 's', {
    fill: { fgColor: { rgb: THEME.surface } },
    font: { name: 'Segoe UI', sz: 9, bold: true, color: { rgb: THEME.textSecondary } },
    alignment: { horizontal: 'center', vertical: 'center' },
    border: {
      bottom: { style: 'medium', color: { rgb: THEME.borderDark } },
      left: { style: 'thin', color: { rgb: THEME.borderDark } },
      right: { style: 'thin', color: { rgb: THEME.borderDark } },
    },
  });
  for (let c = 1; c < 9; c++) {
    setCell(`${colLetter(c)}3`, '', 's', {
      fill: { fgColor: { rgb: THEME.surface } },
      border: {
        bottom: { style: 'medium', color: { rgb: THEME.borderDark } },
        right: c === 8 ? { style: 'thin', color: { rgb: THEME.borderDark } } : undefined,
      },
    });
  }
  merges.push({ s: { r: 2, c: 0 }, e: { r: 2, c: 8 } });

  // ----------------------------------------------------
  // ROW 5 & 6: KPI STAT BLOCKS (Matches Dashboard StatBlock & Card)
  // Dark Surface (#1A1724) with signature 4px neon top stripes
  // ----------------------------------------------------

  // Card 1: TOTAL EXPENSES (Neon Coral Top Stripe) - B5:C6
  setCell('B5', 'TOTAL EXPENSES', 's', {
    fill: { fgColor: { rgb: THEME.surface } },
    font: { name: 'Segoe UI', sz: 8, bold: true, color: { rgb: THEME.coral } },
    alignment: { horizontal: 'center', vertical: 'center' },
    border: {
      top: { style: 'medium', color: { rgb: THEME.coral } },
      left: { style: 'thin', color: { rgb: THEME.borderDark } },
      right: { style: 'thin', color: { rgb: THEME.borderDark } },
    },
  });
  setCell('C5', '', 's', {
    fill: { fgColor: { rgb: THEME.surface } },
    border: {
      top: { style: 'medium', color: { rgb: THEME.coral } },
      right: { style: 'thin', color: { rgb: THEME.borderDark } },
    },
  });
  merges.push({ s: { r: 4, c: 1 }, e: { r: 4, c: 2 } });

  setCell('B6', `- ${currency}${totalExpenses.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`, 's', {
    fill: { fgColor: { rgb: THEME.surface } },
    font: { name: 'Segoe UI', sz: 12, bold: true, color: { rgb: THEME.coral } },
    alignment: { horizontal: 'center', vertical: 'center' },
    border: {
      bottom: { style: 'medium', color: { rgb: THEME.borderDark } },
      left: { style: 'thin', color: { rgb: THEME.borderDark } },
      right: { style: 'thin', color: { rgb: THEME.borderDark } },
    },
  });
  setCell('C6', '', 's', {
    fill: { fgColor: { rgb: THEME.surface } },
    border: {
      bottom: { style: 'medium', color: { rgb: THEME.borderDark } },
      right: { style: 'thin', color: { rgb: THEME.borderDark } },
    },
  });
  merges.push({ s: { r: 5, c: 1 }, e: { r: 5, c: 2 } });

  // Card 2: TOTAL INCOME (Toxic Lime Top Stripe) - D5:E6
  setCell('D5', 'TOTAL INCOME', 's', {
    fill: { fgColor: { rgb: THEME.surface } },
    font: { name: 'Segoe UI', sz: 8, bold: true, color: { rgb: THEME.lime } },
    alignment: { horizontal: 'center', vertical: 'center' },
    border: {
      top: { style: 'medium', color: { rgb: THEME.lime } },
      left: { style: 'thin', color: { rgb: THEME.borderDark } },
      right: { style: 'thin', color: { rgb: THEME.borderDark } },
    },
  });
  setCell('E5', '', 's', {
    fill: { fgColor: { rgb: THEME.surface } },
    border: {
      top: { style: 'medium', color: { rgb: THEME.lime } },
      right: { style: 'thin', color: { rgb: THEME.borderDark } },
    },
  });
  merges.push({ s: { r: 4, c: 3 }, e: { r: 4, c: 4 } });

  setCell('D6', `+ ${currency}${totalIncome.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`, 's', {
    fill: { fgColor: { rgb: THEME.surface } },
    font: { name: 'Segoe UI', sz: 12, bold: true, color: { rgb: THEME.lime } },
    alignment: { horizontal: 'center', vertical: 'center' },
    border: {
      bottom: { style: 'medium', color: { rgb: THEME.borderDark } },
      left: { style: 'thin', color: { rgb: THEME.borderDark } },
      right: { style: 'thin', color: { rgb: THEME.borderDark } },
    },
  });
  setCell('E6', '', 's', {
    fill: { fgColor: { rgb: THEME.surface } },
    border: {
      bottom: { style: 'medium', color: { rgb: THEME.borderDark } },
      right: { style: 'thin', color: { rgb: THEME.borderDark } },
    },
  });
  merges.push({ s: { r: 5, c: 3 }, e: { r: 5, c: 4 } });

  // Card 3: NET CASH FLOW (Electric Violet Top Stripe) - F5:G6
  const isNetPositive = netBalance >= 0;
  const netPrefix = isNetPositive ? '+ ' : '- ';
  const netColor = isNetPositive ? THEME.lime : THEME.coral;

  setCell('F5', 'NET CASH FLOW', 's', {
    fill: { fgColor: { rgb: THEME.surface } },
    font: { name: 'Segoe UI', sz: 8, bold: true, color: { rgb: THEME.violet } },
    alignment: { horizontal: 'center', vertical: 'center' },
    border: {
      top: { style: 'medium', color: { rgb: THEME.violet } },
      left: { style: 'thin', color: { rgb: THEME.borderDark } },
      right: { style: 'thin', color: { rgb: THEME.borderDark } },
    },
  });
  setCell('G5', '', 's', {
    fill: { fgColor: { rgb: THEME.surface } },
    border: {
      top: { style: 'medium', color: { rgb: THEME.violet } },
      right: { style: 'thin', color: { rgb: THEME.borderDark } },
    },
  });
  merges.push({ s: { r: 4, c: 5 }, e: { r: 4, c: 6 } });

  setCell('F6', `${netPrefix}${currency}${Math.abs(netBalance).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`, 's', {
    fill: { fgColor: { rgb: THEME.surface } },
    font: { name: 'Segoe UI', sz: 12, bold: true, color: { rgb: netColor } },
    alignment: { horizontal: 'center', vertical: 'center' },
    border: {
      bottom: { style: 'medium', color: { rgb: THEME.borderDark } },
      left: { style: 'thin', color: { rgb: THEME.borderDark } },
      right: { style: 'thin', color: { rgb: THEME.borderDark } },
    },
  });
  setCell('G6', '', 's', {
    fill: { fgColor: { rgb: THEME.surface } },
    border: {
      bottom: { style: 'medium', color: { rgb: THEME.borderDark } },
      right: { style: 'thin', color: { rgb: THEME.borderDark } },
    },
  });
  merges.push({ s: { r: 5, c: 5 }, e: { r: 5, c: 6 } });

  // Card 4: TRANSACTIONS (Iridescent Pink Top Stripe) - H5:I6
  setCell('H5', 'TRANSACTIONS', 's', {
    fill: { fgColor: { rgb: THEME.surface } },
    font: { name: 'Segoe UI', sz: 8, bold: true, color: { rgb: THEME.pink } },
    alignment: { horizontal: 'center', vertical: 'center' },
    border: {
      top: { style: 'medium', color: { rgb: THEME.pink } },
      left: { style: 'thin', color: { rgb: THEME.borderDark } },
      right: { style: 'thin', color: { rgb: THEME.borderDark } },
    },
  });
  setCell('I5', '', 's', {
    fill: { fgColor: { rgb: THEME.surface } },
    border: {
      top: { style: 'medium', color: { rgb: THEME.pink } },
      right: { style: 'thin', color: { rgb: THEME.borderDark } },
    },
  });
  merges.push({ s: { r: 4, c: 7 }, e: { r: 4, c: 8 } });

  setCell('H6', `${transactionCount} Records`, 's', {
    fill: { fgColor: { rgb: THEME.surface } },
    font: { name: 'Segoe UI', sz: 12, bold: true, color: { rgb: THEME.textPrimary } },
    alignment: { horizontal: 'center', vertical: 'center' },
    border: {
      bottom: { style: 'medium', color: { rgb: THEME.borderDark } },
      left: { style: 'thin', color: { rgb: THEME.borderDark } },
      right: { style: 'thin', color: { rgb: THEME.borderDark } },
    },
  });
  setCell('I6', '', 's', {
    fill: { fgColor: { rgb: THEME.surface } },
    border: {
      bottom: { style: 'medium', color: { rgb: THEME.borderDark } },
      right: { style: 'thin', color: { rgb: THEME.borderDark } },
    },
  });
  merges.push({ s: { r: 5, c: 7 }, e: { r: 5, c: 8 } });

  // ----------------------------------------------------
  // ROW 8: BREADBUDDY SIGNATURE GRADIENT TABLE HEADERS
  // Smoothly transitions from Electric Violet -> Lavender -> Iridescent Pink
  // (Anchored to true BreadBuddy brand tokens, never bleeding into red)
  // ----------------------------------------------------
  const headers = [
    { title: 'Ref ID', bg: '6D28D9' },         // Royal Violet
    { title: 'Title / Merchant', bg: '7C3AED' }, // Deep Violet
    { title: `Amount (${currency})`, bg: '8B5CF6' }, // Vibrant Violet
    { title: 'Type', bg: THEME.violet },        // 9B59F5: BreadBuddy Electric Violet
    { title: 'Category', bg: 'A855F7' },        // Purple Accent
    { title: 'Payment Method', bg: THEME.lavender }, // B47AEA: BreadBuddy Lavender
    { title: 'Date', bg: 'C084FC' },            // Light Lavender
    { title: 'Time', bg: 'E879F9' },            // Orchid Pink
    { title: 'Notes / Description', bg: THEME.pink }, // FF71CE: BreadBuddy Iridescent Pink
  ];

  headers.forEach((h, idx) => {
    const cellRef = `${colLetter(idx)}8`;
    setCell(cellRef, h.title, 's', {
      fill: { fgColor: { rgb: h.bg } },
      font: { name: 'Segoe UI', sz: 10, bold: true, color: { rgb: 'FFFFFF' } },
      alignment: {
        horizontal: idx === 1 || idx === 8 ? 'left' : idx === 2 ? 'right' : 'center',
        vertical: 'center',
      },
      border: {
        top: { style: 'medium', color: { rgb: THEME.lavender } },
        bottom: { style: 'medium', color: { rgb: THEME.borderDark } },
        left: { style: 'thin', color: { rgb: '8B5CF6' } },
        right: { style: 'thin', color: { rgb: '8B5CF6' } },
      },
    });
  });

  // ----------------------------------------------------
  // ROWS 9+: DATA ROWS
  // ----------------------------------------------------
  sorted.forEach((t, i) => {
    const rowIdx = 9 + i;
    const isEven = i % 2 === 0;
    const rowBg = isEven ? 'FFFFFF' : 'FAF8FD'; // Pure clean white & subtle violet mist
    const isExpense = t.type === 'expense';

    // 1. Ref ID (string to prevent scientific notation 1.79E+12)
    const formattedId = `TXN-${String(t.id).slice(-6)}`;
    setCell(`A${rowIdx}`, formattedId, 's', {
      fill: { fgColor: { rgb: rowBg } },
      font: { name: 'Segoe UI', sz: 9, color: { rgb: '64748B' } },
      alignment: { horizontal: 'center', vertical: 'center' },
      border: { top: thinBorder, bottom: thinBorder, left: thinBorder, right: thinBorder },
    });

    // 2. Title
    setCell(`B${rowIdx}`, t.title || 'Untitled', 's', {
      fill: { fgColor: { rgb: rowBg } },
      font: { name: 'Segoe UI', sz: 10, bold: true, color: { rgb: THEME.surface } },
      alignment: { horizontal: 'left', vertical: 'center' },
      border: { top: thinBorder, bottom: thinBorder, left: thinBorder, right: thinBorder },
    });

    // 3. Amount (numeric value, Neon Coral for expense, Toxic Lime for income)
    const numAmount = Number(t.amount) || 0;
    setCell(
      `C${rowIdx}`,
      numAmount,
      'n',
      {
        fill: { fgColor: { rgb: rowBg } },
        font: {
          name: 'Segoe UI',
          sz: 10,
          bold: true,
          color: { rgb: isExpense ? THEME.coral : '16A34A' },
        },
        alignment: { horizontal: 'right', vertical: 'center' },
        border: { top: thinBorder, bottom: thinBorder, left: thinBorder, right: thinBorder },
      },
      '#,##0.00'
    );

    // 4. Type (Badge matching BreadBuddy badge tokens: Coral or Lime)
    const typeLabel = isExpense ? 'Expense' : 'Income';
    const typeBg = isExpense ? 'FFF0EE' : 'F0FDF4';
    const typeFg = isExpense ? THEME.coral : '15803D';
    setCell(`D${rowIdx}`, typeLabel, 's', {
      fill: { fgColor: { rgb: typeBg } },
      font: { name: 'Segoe UI', sz: 9, bold: true, color: { rgb: typeFg } },
      alignment: { horizontal: 'center', vertical: 'center' },
      border: {
        top: { style: 'thin', color: { rgb: isExpense ? THEME.coral : THEME.lime } },
        bottom: { style: 'thin', color: { rgb: isExpense ? THEME.coral : THEME.lime } },
        left: { style: 'thin', color: { rgb: isExpense ? THEME.coral : THEME.lime } },
        right: { style: 'thin', color: { rgb: isExpense ? THEME.coral : THEME.lime } },
      },
    });

    // 5. Category (with emoji)
    setCell(`E${rowIdx}`, getCategoryDisplay(t), 's', {
      fill: { fgColor: { rgb: rowBg } },
      font: { name: 'Segoe UI', sz: 9, color: { rgb: THEME.surface } },
      alignment: { horizontal: 'center', vertical: 'center' },
      border: { top: thinBorder, bottom: thinBorder, left: thinBorder, right: thinBorder },
    });

    // 6. Payment Method
    setCell(`F${rowIdx}`, t.paymentMethod || 'Other', 's', {
      fill: { fgColor: { rgb: rowBg } },
      font: { name: 'Segoe UI', sz: 9, color: { rgb: THEME.textMuted } },
      alignment: { horizontal: 'center', vertical: 'center' },
      border: { top: thinBorder, bottom: thinBorder, left: thinBorder, right: thinBorder },
    });

    // 7. Date (clean string, column width 16 prevents '########')
    setCell(`G${rowIdx}`, t.date || '', 's', {
      fill: { fgColor: { rgb: rowBg } },
      font: { name: 'Segoe UI', sz: 9, color: { rgb: '334155' } },
      alignment: { horizontal: 'center', vertical: 'center' },
      border: { top: thinBorder, bottom: thinBorder, left: thinBorder, right: thinBorder },
    });

    // 8. Time
    setCell(`H${rowIdx}`, t.time || '', 's', {
      fill: { fgColor: { rgb: rowBg } },
      font: { name: 'Segoe UI', sz: 9, color: { rgb: '64748B' } },
      alignment: { horizontal: 'center', vertical: 'center' },
      border: { top: thinBorder, bottom: thinBorder, left: thinBorder, right: thinBorder },
    });

    // 9. Description / Notes
    const descText = t.description || t.notes || '';
    setCell(`I${rowIdx}`, descText, 's', {
      fill: { fgColor: { rgb: rowBg } },
      font: { name: 'Segoe UI', sz: 9, italic: true, color: { rgb: '64748B' } },
      alignment: { horizontal: 'left', vertical: 'center' },
      border: { top: thinBorder, bottom: thinBorder, left: thinBorder, right: thinBorder },
    });
  });

  // ----------------------------------------------------
  // GRAND TOTAL SUMMARY ROW (Matches BreadBuddy Dark Surface with Violet Accent)
  // ----------------------------------------------------
  const totalRowIdx = 9 + sorted.length;
  const doubleVioletBorder = { style: 'double', color: { rgb: THEME.violet } };
  const mediumVioletBorder = { style: 'medium', color: { rgb: THEME.violet } };

  setCell(`A${totalRowIdx}`, 'TOTAL SPENT:', 's', {
    fill: { fgColor: { rgb: THEME.surface } },
    font: { name: 'Segoe UI', sz: 10, bold: true, color: { rgb: THEME.textPrimary } },
    alignment: { horizontal: 'right', vertical: 'center' },
    border: {
      top: mediumVioletBorder,
      bottom: doubleVioletBorder,
      left: { style: 'thin', color: { rgb: THEME.borderDark } },
    },
  });
  setCell(`B${totalRowIdx}`, '', 's', {
    fill: { fgColor: { rgb: THEME.surface } },
    border: { top: mediumVioletBorder, bottom: doubleVioletBorder },
  });
  merges.push({ s: { r: totalRowIdx - 1, c: 0 }, e: { r: totalRowIdx - 1, c: 1 } });

  setCell(
    `C${totalRowIdx}`,
    totalExpenses,
    'n',
    {
      fill: { fgColor: { rgb: THEME.surface } },
      font: { name: 'Segoe UI', sz: 11, bold: true, color: { rgb: THEME.coral } },
      alignment: { horizontal: 'right', vertical: 'center' },
      border: {
        top: mediumVioletBorder,
        bottom: doubleVioletBorder,
        left: { style: 'thin', color: { rgb: THEME.borderDark } },
        right: { style: 'thin', color: { rgb: THEME.borderDark } },
      },
    },
    '#,##0.00'
  );

  // Fill remaining summary row cells with dark card surface
  for (let c = 3; c < 9; c++) {
    setCell(`${colLetter(c)}${totalRowIdx}`, '', 's', {
      fill: { fgColor: { rgb: THEME.surface } },
      border: {
        top: mediumVioletBorder,
        bottom: doubleVioletBorder,
        right: c === 8 ? { style: 'thin', color: { rgb: THEME.borderDark } } : undefined,
      },
    });
  }

  // ----------------------------------------------------
  // FOOTER NOTE
  // ----------------------------------------------------
  const footerRowIdx = totalRowIdx + 2;
  setCell(`A${footerRowIdx}`, "🍞 BreadBuddy — your money's new bestie", 's', {
    font: { name: 'Segoe UI', sz: 8.5, bold: false, italic: false, color: { rgb: '94A3B8' } },
    alignment: { horizontal: 'left', vertical: 'center' },
  });
  merges.push({ s: { r: footerRowIdx - 1, c: 0 }, e: { r: footerRowIdx - 1, c: 3 } });

  // ----------------------------------------------------
  // WORKSHEET DIMENSIONS & PROPS
  // ----------------------------------------------------
  ws['!ref'] = `A1:I${footerRowIdx}`;
  ws['!merges'] = merges;

  // Generous column widths (prevents '########' date overflow)
  ws['!cols'] = [
    { wch: 15 }, // A: Ref ID
    { wch: 28 }, // B: Title / Merchant
    { wch: 18 }, // C: Amount
    { wch: 14 }, // D: Type
    { wch: 22 }, // E: Category
    { wch: 18 }, // F: Payment Method
    { wch: 16 }, // G: Date
    { wch: 14 }, // H: Time
    { wch: 35 }, // I: Description
  ];

  // Row heights for spacious, modern card feel
  const rowHeights: { hpt: number }[] = [];
  rowHeights[0] = { hpt: 12 };  // row 1: gap
  rowHeights[1] = { hpt: 36 };  // row 2: brand banner
  rowHeights[2] = { hpt: 22 };  // row 3: sub-banner
  rowHeights[3] = { hpt: 12 };  // row 4: gap
  rowHeights[4] = { hpt: 18 };  // row 5: KPI header
  rowHeights[5] = { hpt: 26 };  // row 6: KPI value
  rowHeights[6] = { hpt: 14 };  // row 7: gap
  rowHeights[7] = { hpt: 28 };  // row 8: table header
  for (let i = 0; i < sorted.length; i++) {
    rowHeights[8 + i] = { hpt: 22 }; // data rows
  }
  rowHeights[totalRowIdx - 1] = { hpt: 26 }; // total row
  ws['!rows'] = rowHeights;

  XLSX.utils.book_append_sheet(wb, ws, 'Spending History');

  // Trigger download in browser
  const sanitizedName = (userName || 'user').replace(/[^a-zA-Z0-9_-]/g, '_');
  const filename = `BreadBuddy_Spending_History_${sanitizedName}.xlsx`;
  XLSX.writeFile(wb, filename);

  return filename;
}
