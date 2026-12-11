"""python -m ibvap.worker"""
import asyncio

from ibvap.worker.worker import main

asyncio.run(main())
