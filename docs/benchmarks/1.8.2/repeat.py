"""Plan or repeat the 22 comparisons on the released 1.8.2 source."""
from pathlib import Path
import runpy
import sys

if __name__ == "__main__":
    runner = runpy.run_path(str(Path(__file__).resolve().parents[1] / "1.7.7" / "repeat.py"))
    sys.exit(runner["main"]("1.8.1", "1.8.2"))
