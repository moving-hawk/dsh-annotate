from fixtures.firefox_support import firefox, ROOT
from selenium.webdriver.common.by import By
from selenium.webdriver.support.ui import WebDriverWait
import json
with firefox('dom') as driver:
    driver.get('http://127.0.0.1:38173/fixture/app.html')
    WebDriverWait(driver,15).until(lambda d:len(d.find_elements(By.CSS_SELECTOR,'pre code'))==1)
    value=driver.find_element(By.CSS_SELECTOR,'.md-code-block').get_attribute('outerHTML')
    (ROOT/'evidence'/'code-dom.txt').write_text(value)
    print(value)
