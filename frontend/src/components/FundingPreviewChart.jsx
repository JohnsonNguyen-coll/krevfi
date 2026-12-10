

export function FundingPreviewChart() {
  return <svg className="preview-chart" viewBox="0 0 568 149" role="img" aria-label="Illustrative chart of cumulative Long and Short funding">
    <defs>
      <linearGradient id="chart-fill" x1="0" y1="0" x2="0" y2="1">
        <stop stopColor="#ff9a54" stopOpacity=".32" /><stop offset="1" stopColor="#ff9a54" stopOpacity="0" />
      </linearGradient>
    </defs>
    <g stroke="#2a2725" strokeWidth="1"><path d="M0 33H568 M0 64H568 M0 95H568 M0 126H568" /></g>
    <path fill="url(#chart-fill)" d="M0 113L25 104 50 109 78 91 102 98 126 95 152 75 178 80 198 69 224 78 251 57 276 65 303 46 330 50 356 63 385 41 412 46 439 30 465 34 490 23 518 31 543 19 568 12V126H0Z" />
    <path className="chart-line" pathLength="1" fill="none" stroke="#ffad72" strokeWidth="2" d="M0 113L25 104 50 109 78 91 102 98 126 95 152 75 178 80 198 69 224 78 251 57 276 65 303 46 330 50 356 63 385 41 412 46 439 30 465 34 490 23 518 31 543 19 568 12" />
    <path fill="none" stroke="#909cb4" strokeWidth="1.5" d="M0 117L25 119 50 103 78 109 102 105 126 113 152 98 178 103 198 97 224 102 251 88 276 99 303 92 330 81 356 85 385 75 412 84 439 79 465 72 490 78 518 70 543 76 568 67" />
    <g fill="#989392" fontSize="10" fontFamily="monospace"><text x="0" y="145">MON</text><text x="272" y="145">THU</text><text x="543" y="145">SUN</text></g>
  </svg>;
}
