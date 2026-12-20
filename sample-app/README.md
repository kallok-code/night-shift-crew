# LedgerLite

A tiny personal-expense library for tracking and reporting your finances.

## Installation

```bash
npm install ledgerlite
```

## Usage

```javascript
import { summaryByMonth } from 'ledgerlite';

const data = [
  { date: '2024-01-15', cents: 1000 },
  { date: '2024-01-20', cents: 2000 },
];

const months = summaryByMonth(data);
```

## CLI

```bash
# Import data from CSV file
ledgerlite import file.csv

# Run reports
ledgerlite report --output my-report.csv
```

## License

MIT
