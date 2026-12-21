# TXTUR Space Planner

Internal TXTUR CAD beta. Includes scaled drawing, floor-plan imports, furniture layouts, PDF itemization, and a POS handoff.

## Local preview

Use Python 3.9+ and Node.js. Place this checkout at `work/txtur-space-planner` in the TXTUR workspace so the server can resolve the current website catalog at `work/desktop-website-preview/current` and the POS backend at `outputs/txtur-configurator/checkout.cjs`.

Run from the checkout:

```sh
python3 serve.py 60455
```

Open [Space Planner](http://127.0.0.1:60455/). For POS handoff, run the full local POS on port 60445. Saved projects live outside the checkout in `work/space-planner-projects`.
